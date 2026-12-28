import { z } from "zod";
import { extractFactoryJsonBlock, type FactorySpecStatus } from "./factory-projects.js";

/**
 * AI Software Factory — design brief and versioned design artifacts.
 *
 * Each project has one design brief (markdown, versioned) and a register of
 * design artifacts (DES-001, ...): links to wireframes, mockups, prototypes
 * and flows, each with an append-only version history. The brief and the
 * artifact versions current at submission are approved together as the
 * design package; delivery agents receive only approved versions.
 */

/** Same lifecycle as the specification. */
export type FactoryDesignStatus = FactorySpecStatus;

export const FACTORY_DESIGN_ARTIFACT_KINDS = ["wireframe", "mockup", "prototype", "user_flow", "style_guide", "asset", "other"] as const;
export type FactoryDesignArtifactKind = (typeof FACTORY_DESIGN_ARTIFACT_KINDS)[number];

export const MAX_FACTORY_DESIGN_BRIEF_LENGTH = 100_000;
export const MAX_FACTORY_DESIGN_ARTIFACTS_PER_PROJECT = 500;

/** Issue document key the designer writes the brief to, and the key agents receive it under. */
export const FACTORY_DESIGN_BRIEF_DOCUMENT_KEY = "design-brief";
/** Issue document key agents report artifacts in. The approved index reaches agents as `approved-design-artifacts`. */
export const FACTORY_DESIGN_ARTIFACTS_DOCUMENT_KEY = "design-artifacts";

export const FACTORY_DESIGN_BRIEF_SECTIONS = [
  "Goals and success measures",
  "Users and personas",
  "Key user journeys (each traced to its REQ keys)",
  "Information architecture and screen inventory",
  "Interaction, content and empty, loading and error states",
  "Visual direction (brand, typography, colour, imagery, components)",
  "Accessibility (WCAG 2.2 AA at minimum)",
  "Platforms and responsive behaviour",
  "Design deliverables (the artifacts to produce)",
  "Open questions and assumptions",
] as const;

/** Stable key for the Nth design artifact of a project: DES-001, DES-002, ... */
export function factoryDesignArtifactKey(number: number): string {
  return `DES-${String(number).padStart(3, "0")}`;
}

/** Artifact links are rendered as links, so only web URLs are accepted. */
export const factoryDesignUrlSchema = z.string().trim().max(2_000).url().refine((value) => /^https?:\/\//i.test(value), "Use an http or https link.");
const requirementKeySchema = z.string().trim().toUpperCase().regex(/^REQ-\d{3,}$/, "Use requirement keys such as REQ-001.");

export const updateFactoryDesignBriefSchema = z.object({
  body: z.string().max(MAX_FACTORY_DESIGN_BRIEF_LENGTH),
  /** Optimistic concurrency: the version the editor started from. */
  expectedVersion: z.number().int().min(0),
}).strict();
export type UpdateFactoryDesignBriefInput = z.infer<typeof updateFactoryDesignBriefSchema>;

export const createFactoryDesignArtifactSchema = z.object({
  title: z.string().trim().min(1).max(200),
  kind: z.enum(FACTORY_DESIGN_ARTIFACT_KINDS).default("mockup"),
  description: z.string().trim().max(5_000).default(""),
  requirementKeys: z.array(requirementKeySchema).max(20).default([]),
  url: factoryDesignUrlSchema,
  note: z.string().trim().max(5_000).default(""),
}).strict();
export type CreateFactoryDesignArtifactInput = z.infer<typeof createFactoryDesignArtifactSchema>;

export const updateFactoryDesignArtifactSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  kind: z.enum(FACTORY_DESIGN_ARTIFACT_KINDS).optional(),
  description: z.string().trim().max(5_000).optional(),
  requirementKeys: z.array(requirementKeySchema).max(20).optional(),
}).strict();
export type UpdateFactoryDesignArtifactInput = z.infer<typeof updateFactoryDesignArtifactSchema>;

export const addFactoryDesignArtifactVersionSchema = z.object({
  url: factoryDesignUrlSchema,
  note: z.string().trim().max(5_000).default(""),
}).strict();
export type AddFactoryDesignArtifactVersionInput = z.infer<typeof addFactoryDesignArtifactVersionSchema>;

export const startFactoryDesignBriefGenerationSchema = z.object({
  /** Optional: without it the server picks an agent by role. */
  agentId: z.string().uuid().optional(),
  feedback: z.string().trim().max(5_000).optional(),
}).strict();
export type StartFactoryDesignBriefGenerationInput = z.infer<typeof startFactoryDesignBriefGenerationSchema>;

// ---------------------------------------------------------------------------
// Agent documents
// ---------------------------------------------------------------------------

export type FactoryDesignArtifactReport =
  | { kind: "new"; title: string; artifactKind: FactoryDesignArtifactKind; description: string; requirementKeys: string[]; url: string; note: string }
  | { kind: "version"; artifactKey: string; url: string; note: string };

const text = (value: unknown, limit: number) => typeof value === "string" ? value.trim().slice(0, limit) : "";

/** Normalized artifact title, so a re-report of the same artifact adds a version rather than a duplicate. */
export function factoryDesignArtifactIdentity(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Reads an agent's `design-artifacts` document: `{ "artifacts": [...] }` or a
 * bare list. `{ artifact: "DES-001", url, note }` adds a version to a known
 * artifact; `{ title, kind, url, description, requirementKeys, note }` adds an
 * artifact (or a version, when an artifact with that title exists).
 */
export function parseFactoryDesignArtifactReport(
  markdown: string,
  knownArtifactKeys: ReadonlySet<string>,
  knownRequirementKeys: ReadonlySet<string>,
): { reports: FactoryDesignArtifactReport[]; warnings: string[] } {
  const raw = extractFactoryJsonBlock(markdown);
  const list = Array.isArray(raw) ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { artifacts?: unknown }).artifacts) ? (raw as { artifacts: unknown[] }).artifacts
      : null;
  if (!list) throw new Error("The design artifacts report must be a JSON object with an artifacts list.");
  const reports: FactoryDesignArtifactReport[] = [];
  const warnings: string[] = [];
  list.slice(0, 200).forEach((item, index) => {
    const value = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : {};
    const url = factoryDesignUrlSchema.safeParse(value.url);
    if (!url.success) {
      warnings.push(`Ignored entry ${index + 1}: it needs an http or https url.`);
      return;
    }
    const note = text(value.note, 5_000);
    const artifactKey = text(value.artifact, 20).toUpperCase();
    if (artifactKey) {
      if (!knownArtifactKeys.has(artifactKey)) {
        warnings.push(`Ignored entry ${index + 1}: unknown artifact "${artifactKey}".`);
        return;
      }
      reports.push({ kind: "version", artifactKey, url: url.data, note });
      return;
    }
    const title = text(value.title, 200);
    if (!title) {
      warnings.push(`Ignored entry ${index + 1}: a new artifact needs a title.`);
      return;
    }
    const kindValue = typeof value.kind === "string" ? value.kind.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
    const keys = [...new Set((Array.isArray(value.requirementKeys) ? value.requirementKeys : [])
      .filter((key): key is string => typeof key === "string")
      .map((key) => key.trim().toUpperCase()))];
    const unknown = keys.filter((key) => !knownRequirementKeys.has(key));
    if (unknown.length > 0) warnings.push(`Removed unknown requirement keys from "${title}": ${unknown.join(", ")}.`);
    reports.push({
      kind: "new",
      title,
      artifactKind: (FACTORY_DESIGN_ARTIFACT_KINDS as readonly string[]).includes(kindValue) ? kindValue as FactoryDesignArtifactKind : "other",
      description: text(value.description, 5_000),
      requirementKeys: keys.filter((key) => knownRequirementKeys.has(key)).slice(0, 20),
      url: url.data,
      note,
    });
  });
  return { reports, warnings };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export interface FactoryDesignArtifactForIndex {
  key: string;
  title: string;
  kind: FactoryDesignArtifactKind;
  description: string;
  requirementKeys: string[];
  versions: Array<{ version: number; url: string; note: string; createdAt: string | Date }>;
  /** Approved version number, 0 when never approved. */
  approvedVersion: number;
}

const KIND_LABELS: Record<FactoryDesignArtifactKind, string> = {
  wireframe: "wireframe",
  mockup: "mockup",
  prototype: "prototype",
  user_flow: "user flow",
  style_guide: "style guide",
  asset: "asset",
  other: "other",
};

/** Approved artifact versions, as delivery agents receive them. */
export function formatFactoryApprovedDesignArtifacts(artifacts: FactoryDesignArtifactForIndex[]): string {
  const approved = artifacts
    .map((artifact) => ({ artifact, version: artifact.versions.find((entry) => entry.version === artifact.approvedVersion) }))
    .filter((entry): entry is { artifact: FactoryDesignArtifactForIndex; version: FactoryDesignArtifactForIndex["versions"][number] } => Boolean(entry.version));
  if (approved.length === 0) return "_No approved design artifacts._";
  return approved.map(({ artifact, version }) => [
    `- **${artifact.key}** ${artifact.title} (${KIND_LABELS[artifact.kind]}, v${version.version}): ${version.url}`,
    ...(artifact.requirementKeys.length > 0 ? [`  Requirements: ${artifact.requirementKeys.join(", ")}`] : []),
    ...(artifact.description ? [`  ${artifact.description}`] : []),
    ...(version.note ? [`  Version note: ${version.note}`] : []),
  ].join("\n")).join("\n");
}

/** Downloadable design pack: the brief plus every artifact with its full version history. */
export function formatFactoryDesignPack(input: {
  projectName: string;
  generatedAt: string | Date;
  brief: { body: string; version: number; approvedVersion: number; approvedBody: string | null };
  artifacts: FactoryDesignArtifactForIndex[];
}): string {
  const date = (value: string | Date) => new Date(value).toISOString().slice(0, 10);
  const { brief } = input;
  const briefBody = brief.approvedBody ?? brief.body;
  const briefLabel = brief.approvedBody
    ? `Approved v${brief.approvedVersion}${brief.version > brief.approvedVersion ? ` (draft v${brief.version} in progress)` : ""}`
    : brief.body.trim() ? `Draft v${brief.version}, not yet approved` : "Not written yet";
  return [
    `# Design pack: ${input.projectName}`,
    "",
    `Generated ${date(input.generatedAt)}. Design brief: ${briefLabel}.`,
    "",
    "## Design brief",
    "",
    briefBody.trim() || "_No design brief yet._",
    "",
    "## Design artifacts",
    "",
    ...(input.artifacts.length === 0 ? ["_No design artifacts yet._"] : input.artifacts.flatMap((artifact) => [
      `### ${artifact.key}: ${artifact.title}`,
      "",
      `Kind: ${KIND_LABELS[artifact.kind]} · Approved version: ${artifact.approvedVersion > 0 ? `v${artifact.approvedVersion}` : "none"}${artifact.requirementKeys.length > 0 ? ` · Requirements: ${artifact.requirementKeys.join(", ")}` : ""}`,
      ...(artifact.description ? ["", artifact.description] : []),
      "",
      ...[...artifact.versions].sort((a, b) => b.version - a.version).map((version) =>
        `- v${version.version} (${date(version.createdAt)})${version.version === artifact.approvedVersion ? " **approved**" : ""}: ${version.url}${version.note ? ` — ${version.note}` : ""}`),
      "",
    ])),
  ].join("\n");
}
