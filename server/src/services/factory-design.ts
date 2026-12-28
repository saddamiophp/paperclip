import { and, asc, desc, eq, inArray } from "drizzle-orm";
import {
  agents,
  approvals,
  documents,
  factoryDesignArtifacts,
  factoryDesignArtifactVersions,
  factoryDesignBriefs,
  issueDocuments,
  issues,
  projects,
  type Db,
} from "@paperclipai/db";
import {
  FACTORY_DESIGN_ARTIFACTS_DOCUMENT_KEY,
  MAX_FACTORY_DESIGN_ARTIFACTS_PER_PROJECT,
  factoryDesignArtifactIdentity,
  factoryDesignArtifactKey,
  parseFactoryDesignArtifactReport,
  type AddFactoryDesignArtifactVersionInput,
  type CreateFactoryDesignArtifactInput,
  type FactoryDesignArtifactKind,
  type FactoryDesignStatus,
  type UpdateFactoryDesignArtifactInput,
  type UpdateFactoryDesignBriefInput,
} from "@paperclipai/shared";
import { conflict, notFound, unprocessable } from "../errors.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { writeApprovalChange } from "./approval-work-notifications.js";
import { factoryKnownRequirementKeys } from "./factory-decisions.js";

/**
 * AI Software Factory — design brief and versioned design artifacts.
 *
 * The brief and the artifact versions current at submission are approved
 * together as the design package. While it is in review the brief is locked,
 * but artifacts can still get new versions: approval applies the submitted
 * snapshot, so anything newer stays unapproved. Agents add artifacts in a
 * `design-artifacts` document on any task of the project; each document
 * revision is imported once (keyed by issue, revision and entry).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type BriefRow = typeof factoryDesignBriefs.$inferSelect;
type ArtifactRow = typeof factoryDesignArtifacts.$inferSelect;

export interface FactoryDesignActor {
  userId: string | null;
}

const MAX_REPORT_DOCUMENTS_PER_IMPORT = 100;

function actorFields(actor: FactoryDesignActor) {
  return { actorType: "user" as const, actorId: actor.userId ?? "board", responsibleUserIdOverride: actor.userId };
}

/** Locks the project's design brief row, creating it on first use. Serializes edits, key allocation and imports. */
export async function factoryDesignBriefRow(tx: Tx, companyId: string, projectId: string) {
  await tx.insert(factoryDesignBriefs).values({ companyId, projectId }).onConflictDoNothing();
  const [brief] = await tx.select().from(factoryDesignBriefs)
    .where(and(eq(factoryDesignBriefs.companyId, companyId), eq(factoryDesignBriefs.projectId, projectId)))
    .for("update");
  if (!brief) throw new Error("Factory design brief row missing after upsert");
  return brief;
}

/** An approved package with a change waiting becomes a draft again; the approved versions stay what agents receive. */
async function markChanged(tx: Tx, brief: BriefRow) {
  if (brief.status === "approved" || brief.status === "changes_requested") {
    await tx.update(factoryDesignBriefs).set({ status: "draft", updatedAt: new Date() }).where(eq(factoryDesignBriefs.id, brief.id));
  }
}

/** Replaces the brief's body with an agent's draft inside the caller's transaction. */
export async function importFactoryDesignBriefDraft(tx: Tx, companyId: string, projectId: string, body: string, jobId: string) {
  const brief = await factoryDesignBriefRow(tx, companyId, projectId);
  if (brief.status === "in_review") throw conflict("The design package is in review.");
  await tx.update(factoryDesignBriefs).set({
    body, version: brief.version + 1, status: "draft", reviewNote: null, generatedByJobId: jobId, updatedByUserId: null, updatedAt: new Date(),
  }).where(eq(factoryDesignBriefs.id, brief.id));
  return brief.version + 1;
}

async function insertArtifact(
  tx: Tx,
  brief: BriefRow,
  input: { title: string; kind: FactoryDesignArtifactKind; description: string; requirementKeys: string[] },
  creator: { userId?: string | null; agentId?: string | null },
) {
  if (brief.nextArtifactNumber > MAX_FACTORY_DESIGN_ARTIFACTS_PER_PROJECT) {
    throw unprocessable(`A project can have at most ${MAX_FACTORY_DESIGN_ARTIFACTS_PER_PROJECT} design artifacts`);
  }
  const number = brief.nextArtifactNumber;
  await tx.update(factoryDesignBriefs).set({ nextArtifactNumber: number + 1, updatedAt: new Date() }).where(eq(factoryDesignBriefs.id, brief.id));
  brief.nextArtifactNumber = number + 1;
  const [row] = await tx.insert(factoryDesignArtifacts).values({
    companyId: brief.companyId,
    projectId: brief.projectId,
    number,
    key: factoryDesignArtifactKey(number),
    identity: factoryDesignArtifactIdentity(input.title),
    title: input.title,
    kind: input.kind,
    description: input.description,
    requirementKeys: input.requirementKeys,
    createdByUserId: creator.userId ?? null,
    createdByAgentId: creator.agentId ?? null,
  }).returning();
  return row!;
}

async function insertVersion(
  tx: Tx,
  artifact: ArtifactRow,
  input: { url: string; note: string },
  source: { userId?: string | null; agentId?: string | null; issueId?: string | null; sourceKey?: string | null },
) {
  const version = artifact.latestVersion + 1;
  await tx.insert(factoryDesignArtifactVersions).values({
    companyId: artifact.companyId,
    projectId: artifact.projectId,
    artifactId: artifact.id,
    version,
    url: input.url,
    note: input.note,
    sourceIssueId: source.issueId ?? null,
    sourceKey: source.sourceKey ?? null,
    createdByAgentId: source.agentId ?? null,
    createdByUserId: source.userId ?? null,
  });
  await tx.update(factoryDesignArtifacts).set({ latestVersion: version, updatedAt: new Date() }).where(eq(factoryDesignArtifacts.id, artifact.id));
  artifact.latestVersion = version;
  return version;
}

export function factoryDesignService(db: Db) {
  async function requireProject(companyId: string, projectId: string) {
    const [project] = await db.select({ id: projects.id, name: projects.name }).from(projects)
      .where(and(eq(projects.companyId, companyId), eq(projects.id, projectId)));
    if (!project) throw notFound("Project not found");
    return project;
  }

  async function mutate<T>(work: (tx: Tx, publications: ActivityPublication[]) => Promise<T>) {
    const publications: ActivityPublication[] = [];
    const result = await db.transaction((tx) => work(tx, publications));
    for (const publication of publications) publishActivity(publication);
    return result;
  }

  async function projectArtifacts(tx: Tx | Db, companyId: string, projectId: string) {
    return tx.select().from(factoryDesignArtifacts)
      .where(and(eq(factoryDesignArtifacts.companyId, companyId), eq(factoryDesignArtifacts.projectId, projectId)))
      .orderBy(asc(factoryDesignArtifacts.number));
  }

  /** Applies a decided design package approval: the submitted brief and artifact versions become the approved ones. */
  async function reconcilePackage(companyId: string, projectId: string) {
    await mutate(async (tx, publications) => {
      const [brief] = await tx.select().from(factoryDesignBriefs)
        .where(and(eq(factoryDesignBriefs.companyId, companyId), eq(factoryDesignBriefs.projectId, projectId)))
        .for("update");
      if (!brief || brief.status !== "in_review" || !brief.approvalId) return;
      const [approval] = await tx.select({ status: approvals.status, decisionNote: approvals.decisionNote, decidedByUserId: approvals.decidedByUserId })
        .from(approvals).where(and(eq(approvals.companyId, companyId), eq(approvals.id, brief.approvalId)));
      if (!approval || approval.status === "pending") return;
      const now = new Date();
      const system = { actorType: "system" as const, actorId: "factory-design", responsibleUserIdOverride: approval.decidedByUserId };
      if (approval.status === "approved") {
        const submitted = brief.submittedArtifactVersions ?? {};
        for (const [artifactId, version] of Object.entries(submitted)) {
          await tx.update(factoryDesignArtifacts).set({ approvedVersion: version, updatedAt: now })
            .where(and(eq(factoryDesignArtifacts.companyId, companyId), eq(factoryDesignArtifacts.id, artifactId)));
        }
        const artifacts = await projectArtifacts(tx, companyId, projectId);
        // Versions added during the review are not part of the approval.
        const newer = artifacts.some((artifact) => artifact.latestVersion > (submitted[artifact.id] ?? artifact.approvedVersion));
        await tx.update(factoryDesignBriefs).set({
          status: newer ? "draft" : "approved",
          approvedVersion: brief.submittedVersion ?? brief.version,
          approvedBody: brief.body,
          approvedAt: now,
          reviewNote: approval.decisionNote,
          updatedAt: now,
        }).where(eq(factoryDesignBriefs.id, brief.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...system, action: "factory_design.approved", entityType: "project", entityId: projectId,
          details: { approvalId: brief.approvalId, briefVersion: brief.submittedVersion ?? brief.version, artifacts: Object.keys(submitted).length },
        }, publications);
      } else {
        const status: FactoryDesignStatus = approval.status === "cancelled" ? "draft" : "changes_requested";
        await tx.update(factoryDesignBriefs).set({ status, reviewNote: approval.decisionNote, updatedAt: now }).where(eq(factoryDesignBriefs.id, brief.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...system, action: status === "draft" ? "factory_design.review_cancelled" : "factory_design.changes_requested",
          entityType: "project", entityId: projectId, details: { approvalId: brief.approvalId, approvalStatus: approval.status },
        }, publications);
      }
    });
  }

  /** Imports new revisions of `design-artifacts` documents on the project's tasks. */
  async function importTaskArtifacts(companyId: string, projectId: string) {
    const docs = await db.select({
      issueId: issues.id,
      revisionId: documents.latestRevisionId,
      body: documents.latestBody,
      agentId: documents.updatedByAgentId,
      createdByAgentId: documents.createdByAgentId,
    }).from(issueDocuments)
      .innerJoin(issues, and(eq(issues.id, issueDocuments.issueId), eq(issues.companyId, companyId)))
      .innerJoin(documents, and(eq(documents.id, issueDocuments.documentId), eq(documents.companyId, companyId)))
      .where(and(
        eq(issueDocuments.companyId, companyId),
        eq(issues.projectId, projectId),
        eq(issueDocuments.key, FACTORY_DESIGN_ARTIFACTS_DOCUMENT_KEY),
      ))
      .orderBy(desc(documents.updatedAt))
      .limit(MAX_REPORT_DOCUMENTS_PER_IMPORT);
    docs.reverse();
    const warnings: string[] = [];
    if (docs.length === 0) return { imported: 0, warnings };
    const known = (await factoryKnownRequirementKeys(db, companyId, projectId)).keys;
    let imported = 0;
    for (const doc of docs) {
      const prefix = `${doc.issueId}:${doc.revisionId ?? "initial"}:`;
      const agentId = doc.agentId ?? doc.createdByAgentId ?? null;
      await mutate(async (tx, publications) => {
        const brief = await factoryDesignBriefRow(tx, companyId, projectId);
        const done = new Set((await tx.select({ sourceKey: factoryDesignArtifactVersions.sourceKey }).from(factoryDesignArtifactVersions).where(and(
          eq(factoryDesignArtifactVersions.companyId, companyId),
          eq(factoryDesignArtifactVersions.sourceIssueId, doc.issueId),
        ))).map((row) => row.sourceKey));
        const artifacts = await projectArtifacts(tx, companyId, projectId);
        const byKey = new Map(artifacts.map((row) => [row.key, row]));
        const byIdentity = new Map(artifacts.map((row) => [row.identity, row]));
        let parsed;
        try {
          parsed = parseFactoryDesignArtifactReport(doc.body, new Set(byKey.keys()), known);
        } catch (error) {
          warnings.push(`Task ${doc.issueId}: ${error instanceof Error ? error.message : "unreadable design artifacts report"}`);
          return;
        }
        if (parsed.reports.length > 0 && parsed.reports.every((_, index) => done.has(`${prefix}${index}`))) return;
        warnings.push(...parsed.warnings);
        let count = 0;
        for (const [index, report] of parsed.reports.entries()) {
          const sourceKey = `${prefix}${index}`;
          if (done.has(sourceKey)) continue;
          const source = { agentId, issueId: doc.issueId, sourceKey };
          let artifact = report.kind === "version" ? byKey.get(report.artifactKey)! : byIdentity.get(factoryDesignArtifactIdentity(report.title));
          if (!artifact && report.kind === "new") {
            artifact = await insertArtifact(tx, brief, {
              title: report.title, kind: report.artifactKind, description: report.description, requirementKeys: report.requirementKeys,
            }, { agentId });
            byKey.set(artifact.key, artifact);
            byIdentity.set(artifact.identity, artifact);
          }
          // A link the artifact already has is not a new version. Checking every version (not only the
          // latest) keeps re-reads idempotent: a skipped entry leaves no source key behind.
          const [existing] = artifact!.latestVersion > 0
            ? await tx.select({ id: factoryDesignArtifactVersions.id }).from(factoryDesignArtifactVersions).where(and(
              eq(factoryDesignArtifactVersions.artifactId, artifact!.id), eq(factoryDesignArtifactVersions.url, report.url),
            )).limit(1)
            : [];
          if (existing) continue;
          await insertVersion(tx, artifact!, { url: report.url, note: report.note }, source);
          count += 1;
        }
        if (count > 0) {
          imported += count;
          await markChanged(tx, brief);
          await logActivity(tx as unknown as Db, {
            companyId, actorType: "system", actorId: "factory-design", action: "factory_design.artifacts_imported",
            entityType: "issue", entityId: doc.issueId, details: { projectId, versions: count },
          }, publications);
        }
      });
    }
    return { imported, warnings };
  }

  async function read(companyId: string, projectId: string) {
    const project = await requireProject(companyId, projectId);
    await reconcilePackage(companyId, projectId);
    const importReport = await importTaskArtifacts(companyId, projectId);
    const brief = await db.transaction((tx) => factoryDesignBriefRow(tx, companyId, projectId));
    const artifacts = await projectArtifacts(db, companyId, projectId);
    const versions = await db.select({
      id: factoryDesignArtifactVersions.id,
      artifactId: factoryDesignArtifactVersions.artifactId,
      version: factoryDesignArtifactVersions.version,
      url: factoryDesignArtifactVersions.url,
      note: factoryDesignArtifactVersions.note,
      sourceIssueId: factoryDesignArtifactVersions.sourceIssueId,
      sourceIssueIdentifier: issues.identifier,
      createdByAgentName: agents.name,
      createdByUserId: factoryDesignArtifactVersions.createdByUserId,
      createdAt: factoryDesignArtifactVersions.createdAt,
    }).from(factoryDesignArtifactVersions)
      .leftJoin(issues, eq(issues.id, factoryDesignArtifactVersions.sourceIssueId))
      .leftJoin(agents, eq(agents.id, factoryDesignArtifactVersions.createdByAgentId))
      .where(and(eq(factoryDesignArtifactVersions.companyId, companyId), eq(factoryDesignArtifactVersions.projectId, projectId)))
      .orderBy(asc(factoryDesignArtifactVersions.version));
    const [approval] = brief.approvalId
      ? await db.select({ id: approvals.id, status: approvals.status, decidedAt: approvals.decidedAt }).from(approvals)
        .where(and(eq(approvals.companyId, companyId), eq(approvals.id, brief.approvalId)))
      : [];
    const { approved: specApproved, keys } = await factoryKnownRequirementKeys(db, companyId, projectId);
    const { submittedArtifactVersions: _snapshot, ...briefFields } = brief;
    return {
      project,
      brief: { ...briefFields, approval: approval ?? null },
      artifacts: artifacts.map((artifact) => ({ ...artifact, versions: versions.filter((version) => version.artifactId === artifact.id) })),
      specApproved,
      requirementKeys: [...keys].sort(),
      pendingChanges: {
        brief: brief.version > brief.approvedVersion,
        artifacts: artifacts.filter((artifact) => artifact.latestVersion > artifact.approvedVersion).map((artifact) => artifact.key),
      },
      importWarnings: importReport.warnings.slice(0, 20),
    };
  }

  async function assertKnownRequirements(companyId: string, projectId: string, keys: string[] | undefined) {
    if (!keys || keys.length === 0) return;
    const known = (await factoryKnownRequirementKeys(db, companyId, projectId)).keys;
    const unknown = keys.filter((key) => !known.has(key));
    if (unknown.length > 0) throw unprocessable(`Unknown requirement keys: ${unknown.join(", ")}.`, { requirementKeys: unknown });
  }

  async function artifactFor(tx: Tx, companyId: string, projectId: string, artifactId: string) {
    const [row] = await tx.select().from(factoryDesignArtifacts).where(and(
      eq(factoryDesignArtifacts.companyId, companyId), eq(factoryDesignArtifacts.projectId, projectId), eq(factoryDesignArtifacts.id, artifactId),
    ));
    if (!row) throw notFound("Design artifact not found");
    return row;
  }

  return {
    read,
    reconcilePackage,
    importTaskArtifacts,

    async updateBrief(companyId: string, projectId: string, actor: FactoryDesignActor, input: UpdateFactoryDesignBriefInput) {
      await requireProject(companyId, projectId);
      await mutate(async (tx, publications) => {
        const brief = await factoryDesignBriefRow(tx, companyId, projectId);
        if (brief.status === "in_review") throw conflict("The design package is in review. Wait for the decision before editing the brief.");
        if (brief.version !== input.expectedVersion) {
          throw conflict("The design brief changed since you opened it. Reload to see the latest version.", { version: brief.version });
        }
        if (brief.body === input.body) return;
        await tx.update(factoryDesignBriefs).set({
          body: input.body, version: brief.version + 1, status: brief.status === "approved" ? "draft" : brief.status,
          updatedByUserId: actor.userId, updatedAt: new Date(),
        }).where(eq(factoryDesignBriefs.id, brief.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_design.brief_updated", entityType: "project", entityId: projectId,
          details: { version: brief.version + 1 },
        }, publications);
      });
      return read(companyId, projectId);
    },

    async createArtifact(companyId: string, projectId: string, actor: FactoryDesignActor, input: CreateFactoryDesignArtifactInput) {
      await requireProject(companyId, projectId);
      await assertKnownRequirements(companyId, projectId, input.requirementKeys);
      await mutate(async (tx, publications) => {
        const brief = await factoryDesignBriefRow(tx, companyId, projectId);
        const identity = factoryDesignArtifactIdentity(input.title);
        const [duplicate] = await tx.select({ key: factoryDesignArtifacts.key }).from(factoryDesignArtifacts).where(and(
          eq(factoryDesignArtifacts.companyId, companyId), eq(factoryDesignArtifacts.projectId, projectId), eq(factoryDesignArtifacts.identity, identity),
        ));
        if (duplicate) throw conflict(`An artifact with this title already exists as ${duplicate.key}. Add a version to it instead.`, { key: duplicate.key });
        const artifact = await insertArtifact(tx, brief, input, { userId: actor.userId });
        await insertVersion(tx, artifact, input, { userId: actor.userId });
        await markChanged(tx, brief);
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_design.artifact_created", entityType: "project", entityId: projectId,
          details: { artifactId: artifact.id, key: artifact.key },
        }, publications);
      });
      return read(companyId, projectId);
    },

    async updateArtifact(companyId: string, projectId: string, artifactId: string, actor: FactoryDesignActor, input: UpdateFactoryDesignArtifactInput) {
      await requireProject(companyId, projectId);
      await assertKnownRequirements(companyId, projectId, input.requirementKeys);
      await mutate(async (tx, publications) => {
        await factoryDesignBriefRow(tx, companyId, projectId);
        const artifact = await artifactFor(tx, companyId, projectId, artifactId);
        const identity = input.title ? factoryDesignArtifactIdentity(input.title) : artifact.identity;
        if (identity !== artifact.identity) {
          const [duplicate] = await tx.select({ key: factoryDesignArtifacts.key }).from(factoryDesignArtifacts).where(and(
            eq(factoryDesignArtifacts.companyId, companyId), eq(factoryDesignArtifacts.projectId, projectId), eq(factoryDesignArtifacts.identity, identity),
          ));
          if (duplicate) throw conflict(`Another artifact already has this title (${duplicate.key}).`, { key: duplicate.key });
        }
        await tx.update(factoryDesignArtifacts).set({ ...input, identity, updatedAt: new Date() }).where(eq(factoryDesignArtifacts.id, artifact.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_design.artifact_updated", entityType: "project", entityId: projectId,
          details: { artifactId, key: artifact.key, fields: Object.keys(input) },
        }, publications);
      });
      return read(companyId, projectId);
    },

    async addVersion(companyId: string, projectId: string, artifactId: string, actor: FactoryDesignActor, input: AddFactoryDesignArtifactVersionInput) {
      await requireProject(companyId, projectId);
      await mutate(async (tx, publications) => {
        const brief = await factoryDesignBriefRow(tx, companyId, projectId);
        const artifact = await artifactFor(tx, companyId, projectId, artifactId);
        const version = await insertVersion(tx, artifact, input, { userId: actor.userId });
        await markChanged(tx, brief);
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_design.artifact_version_added", entityType: "project", entityId: projectId,
          details: { artifactId, key: artifact.key, version },
        }, publications);
      });
      return read(companyId, projectId);
    },

    /** Deletes an artifact that was never approved and is not part of a package in review. */
    async deleteArtifact(companyId: string, projectId: string, artifactId: string, actor: FactoryDesignActor) {
      await requireProject(companyId, projectId);
      await mutate(async (tx, publications) => {
        const brief = await factoryDesignBriefRow(tx, companyId, projectId);
        const artifact = await artifactFor(tx, companyId, projectId, artifactId);
        if (artifact.approvedVersion > 0) throw conflict("Approved artifacts are kept for the record. Add a new version instead.");
        if (brief.status === "in_review" && brief.submittedArtifactVersions?.[artifact.id]) {
          throw conflict("This artifact is part of the design package in review.");
        }
        await tx.delete(factoryDesignArtifacts).where(eq(factoryDesignArtifacts.id, artifact.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_design.artifact_deleted", entityType: "project", entityId: projectId,
          details: { artifactId, key: artifact.key },
        }, publications);
      });
      return read(companyId, projectId);
    },

    /** Submits the brief and the current artifact versions for board approval. */
    async submitPackage(companyId: string, projectId: string, actor: FactoryDesignActor) {
      const project = await requireProject(companyId, projectId);
      const { approved: specApproved } = await factoryKnownRequirementKeys(db, companyId, projectId);
      if (!specApproved) throw conflict("Approve the specification before submitting the design.");
      const publications: ActivityPublication[] = [];
      await writeApprovalChange(db, companyId, async (write) => {
        const tx = write as unknown as Tx;
        const brief = await factoryDesignBriefRow(tx, companyId, projectId);
        if (brief.status === "in_review") throw conflict("The design package is already in review");
        if (!brief.body.trim()) throw unprocessable("Write the design brief before submitting the design.");
        const artifacts = await projectArtifacts(tx, companyId, projectId);
        const changedArtifacts = artifacts.filter((artifact) => artifact.latestVersion > artifact.approvedVersion);
        if (brief.version <= brief.approvedVersion && changedArtifacts.length === 0) {
          throw conflict("Nothing has changed since the last approval.");
        }
        const snapshot = Object.fromEntries(artifacts.filter((artifact) => artifact.latestVersion > 0).map((artifact) => [artifact.id, artifact.latestVersion]));
        const [approval] = await tx.insert(approvals).values({
          companyId,
          type: "request_board_approval",
          requestedByUserId: actor.userId,
          status: "pending",
          payload: {
            title: `Approve the design for ${project.name}`,
            summary: [
              `Design brief v${brief.version}${brief.approvedVersion > 0 ? ` (approved: v${brief.approvedVersion})` : ""}.`,
              `${artifacts.length} design artifact${artifacts.length === 1 ? "" : "s"}${changedArtifacts.length > 0 ? `; new or changed: ${changedArtifacts.map((artifact) => `${artifact.key} v${artifact.latestVersion}`).join(", ")}` : ""}.`,
              "",
              brief.body.slice(0, 4_000),
            ].join("\n"),
            recommendedAction: "Review the brief and the linked artifacts. Approve to hand them to the delivery agents; reject to send them back.",
            nextActionOnApproval: `Design brief v${brief.version} and these artifact versions become the approved design.`,
            factoryDesign: {
              projectId,
              briefVersion: brief.version,
              artifacts: artifacts.filter((artifact) => artifact.latestVersion > 0).map((artifact) => ({ key: artifact.key, version: artifact.latestVersion })),
            },
          },
        }).returning();
        await tx.update(factoryDesignBriefs).set({
          status: "in_review", approvalId: approval!.id, reviewNote: null, submittedVersion: brief.version, submittedArtifactVersions: snapshot, updatedAt: new Date(),
        }).where(eq(factoryDesignBriefs.id, brief.id));
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "factory_design.submitted", entityType: "project", entityId: projectId,
          details: { approvalId: approval!.id, briefVersion: brief.version, artifacts: Object.keys(snapshot).length },
        }, publications);
        await logActivity(tx as unknown as Db, {
          companyId, ...actorFields(actor), action: "approval.created", entityType: "approval", entityId: approval!.id,
          details: { type: approval!.type, projectId, factoryDesign: true },
        }, publications);
      });
      for (const publication of publications) publishActivity(publication);
      return read(companyId, projectId);
    },

    /** Per-project design summary for the Command Center. */
    async summaries(companyId: string, projectIds: string[]) {
      const result = new Map<string, { status: FactoryDesignStatus; approvedVersion: number; version: number; artifactCount: number; pendingArtifacts: number }>();
      if (projectIds.length === 0) return result;
      const briefs = await db.select().from(factoryDesignBriefs)
        .where(and(eq(factoryDesignBriefs.companyId, companyId), inArray(factoryDesignBriefs.projectId, projectIds)));
      const artifacts = await db.select({
        projectId: factoryDesignArtifacts.projectId, latestVersion: factoryDesignArtifacts.latestVersion, approvedVersion: factoryDesignArtifacts.approvedVersion,
      }).from(factoryDesignArtifacts)
        .where(and(eq(factoryDesignArtifacts.companyId, companyId), inArray(factoryDesignArtifacts.projectId, projectIds)));
      for (const brief of briefs) {
        if (brief.version === 0 && brief.nextArtifactNumber === 1) continue;
        const projectArtifactRows = artifacts.filter((row) => row.projectId === brief.projectId);
        result.set(brief.projectId, {
          status: brief.status as FactoryDesignStatus,
          approvedVersion: brief.approvedVersion,
          version: brief.version,
          artifactCount: projectArtifactRows.length,
          pendingArtifacts: projectArtifactRows.filter((row) => row.latestVersion > row.approvedVersion).length,
        });
      }
      return result;
    },
  };
}
