import { z } from "zod";

/**
 * AI Software Factory — release readiness and sign-off.
 *
 * A release is a board sign-off of the project at a version. The readiness
 * report is computed from the other Factory modules (specification, SDLC
 * documents, tests, security, design, decisions, open tasks) and frozen on the
 * release when it is submitted, so the approver and the audit trail see the
 * state that was signed off. Required checks must pass unless the requester
 * gives an override reason, which the approver sees.
 */

export const FACTORY_RELEASE_STATUSES = ["in_review", "approved", "rejected", "cancelled"] as const;
export type FactoryReleaseStatus = (typeof FACTORY_RELEASE_STATUSES)[number];

export type FactoryReleaseCheckLevel = "required" | "advisory";

export interface FactoryReleaseCheck {
  key: string;
  label: string;
  level: FactoryReleaseCheckLevel;
  passed: boolean;
  detail: string;
}

export interface FactoryReleaseReadiness {
  ready: boolean;
  checks: FactoryReleaseCheck[];
  versions: { spec: number; srd: number; sld: number; testPlan: number; decisions: number; design: number };
}

/** Requirement trace status, as computed by the test traceability matrix. */
export interface FactoryReleaseTraceRow {
  key: string;
  priority: string;
  status: "uncovered" | "not_run" | "failing" | "partial" | "passing";
}

export interface FactoryReleaseReadinessInput {
  specVersion: number;
  srdVersion: number;
  sldVersion: number;
  testPlanVersion: number;
  /** Test cases on the plan, approved or not. */
  testCaseCount: number;
  trace: FactoryReleaseTraceRow[];
  security: { blocking: number; unresolved: number; awaitingVerification: number };
  decisions: { baselineVersion: number; drafts: number };
  design: { started: boolean; approvedVersion: number; pendingChanges: boolean };
  openTasks: number;
  /** Names of the Factory reviews still waiting for a decision (spec, SRD, test plan, ...). */
  reviewsInProgress: string[];
}

const MAX_LISTED = 8;

function listKeys(keys: string[]) {
  return keys.length <= MAX_LISTED ? keys.join(", ") : `${keys.slice(0, MAX_LISTED).join(", ")} and ${keys.length - MAX_LISTED} more`;
}

/** The release readiness report: required checks gate the sign-off, advisory checks inform it. */
export function computeFactoryReleaseReadiness(input: FactoryReleaseReadinessInput): FactoryReleaseReadiness {
  const must = input.trace.filter((row) => row.priority === "must");
  const mustNotPassing = must.filter((row) => row.status !== "passing");
  const mustUncovered = must.filter((row) => row.status === "uncovered");
  const failing = input.trace.filter((row) => row.status === "failing");
  const otherNotPassing = input.trace.filter((row) => row.priority !== "must" && row.status !== "passing");
  const checks: FactoryReleaseCheck[] = [
    {
      key: "spec", label: "Requirements approved", level: "required",
      passed: input.specVersion > 0, detail: input.specVersion > 0 ? `baseline v${input.specVersion}` : "not approved",
    },
    {
      // The SRD carries the solution design; a separate SLD is optional.
      key: "documents", label: "SRD approved", level: "required",
      passed: input.srdVersion > 0,
      detail: `SRD ${input.srdVersion > 0 ? `v${input.srdVersion}` : "not approved"}${input.sldVersion > 0 ? ` · SLD v${input.sldVersion}` : ""}`,
    },
    {
      // The release sign-off is the test plan's review: an approved plan passes,
      // and so does a written plan that covers every must-have requirement.
      key: "test_plan", label: "Test plan covers every must-have requirement", level: "required",
      passed: input.testPlanVersion > 0 || (input.testCaseCount > 0 && mustUncovered.length === 0),
      detail: input.testPlanVersion > 0 ? `approved v${input.testPlanVersion}`
        : input.testCaseCount === 0 ? "not written"
        : mustUncovered.length === 0 ? `${input.testCaseCount} test cases` : `uncovered: ${listKeys(mustUncovered.map((row) => row.key))}`,
    },
    {
      key: "must_passing", label: "Every must-have requirement passes its tests", level: "required",
      passed: mustNotPassing.length === 0,
      detail: must.length === 0 ? "no must-have requirements"
        : mustNotPassing.length === 0 ? `${must.length} passing` : `not passing: ${listKeys(mustNotPassing.map((row) => row.key))}`,
    },
    {
      key: "no_failing", label: "No failing or blocked tests", level: "required",
      passed: failing.length === 0, detail: failing.length === 0 ? "none" : `failing: ${listKeys(failing.map((row) => row.key))}`,
    },
    {
      key: "security_blocking", label: "No open critical or high security findings", level: "required",
      passed: input.security.blocking === 0, detail: input.security.blocking === 0 ? "none" : `${input.security.blocking} open`,
    },
    {
      key: "other_passing", label: "Should/could requirements pass their tests", level: "advisory",
      passed: otherNotPassing.length === 0, detail: otherNotPassing.length === 0 ? "all passing" : `not passing: ${listKeys(otherNotPassing.map((row) => row.key))}`,
    },
    {
      key: "security_other", label: "All security findings resolved and fixes verified", level: "advisory",
      passed: input.security.unresolved === 0,
      detail: input.security.unresolved === 0 ? "none open"
        : `${input.security.unresolved} unresolved${input.security.awaitingVerification > 0 ? `, ${input.security.awaitingVerification} awaiting verification` : ""}`,
    },
    {
      key: "design", label: "Design approved and current", level: "advisory",
      passed: !input.design.started || (input.design.approvedVersion > 0 && !input.design.pendingChanges),
      detail: !input.design.started ? "no design for this project"
        : input.design.approvedVersion === 0 ? "not approved" : input.design.pendingChanges ? `approved v${input.design.approvedVersion}, newer changes unapproved` : `v${input.design.approvedVersion}`,
    },
    {
      key: "decisions", label: "Architecture decisions approved", level: "advisory",
      passed: input.decisions.drafts === 0, detail: input.decisions.drafts > 0 ? `${input.decisions.drafts} draft${input.decisions.drafts === 1 ? "" : "s"} unapproved` : input.decisions.baselineVersion > 0 ? `v${input.decisions.baselineVersion}` : "none recorded",
    },
    {
      key: "open_tasks", label: "No open project tasks", level: "advisory",
      passed: input.openTasks === 0, detail: input.openTasks === 0 ? "none" : `${input.openTasks} open`,
    },
    {
      key: "reviews", label: "No reviews in progress", level: "advisory",
      passed: input.reviewsInProgress.length === 0, detail: input.reviewsInProgress.length === 0 ? "none" : input.reviewsInProgress.join(", "),
    },
  ];
  return {
    ready: checks.every((check) => check.level !== "required" || check.passed),
    checks,
    versions: {
      spec: input.specVersion, srd: input.srdVersion, sld: input.sldVersion, testPlan: input.testPlanVersion,
      decisions: input.decisions.baselineVersion, design: input.design.approvedVersion,
    },
  };
}

export const MIN_FACTORY_RELEASE_OVERRIDE_LENGTH = 20;

export const createFactoryReleaseSchema = z.object({
  version: z.string().trim().min(1).max(50).regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/, "Use a version such as 1.0.0 or 2026.12-rc1."),
  notes: z.string().trim().max(20_000).default(""),
  /** Required when a required readiness check fails; shown to the approver. */
  overrideReason: z.string().trim().min(MIN_FACTORY_RELEASE_OVERRIDE_LENGTH, `Explain the override in at least ${MIN_FACTORY_RELEASE_OVERRIDE_LENGTH} characters.`).max(2_000).optional(),
}).strict();
export type CreateFactoryReleaseInput = z.infer<typeof createFactoryReleaseSchema>;

/** Markdown checklist used in the approval request and the release report. */
export function formatFactoryReleaseChecklist(readiness: FactoryReleaseReadiness): string {
  return readiness.checks
    .map((check) => `- [${check.passed ? "x" : " "}] ${check.label} (${check.level}): ${check.detail}`)
    .join("\n");
}

/** A release sign-off record, as a markdown report to keep with the release. */
export function formatFactoryReleaseReport(input: {
  projectName: string;
  version: string;
  status: FactoryReleaseStatus;
  notes: string;
  readiness: FactoryReleaseReadiness;
  overrideReason: string | null;
  decisionNote: string | null;
  requestedAt: string | Date;
  decidedAt: string | Date | null;
}): string {
  const date = (value: string | Date) => new Date(value).toISOString().slice(0, 10);
  const { versions } = input.readiness;
  return [
    `# Release ${input.version} — ${input.projectName}`,
    "",
    `Status: **${input.status.replace("_", " ")}** · requested ${date(input.requestedAt)}${input.decidedAt ? ` · decided ${date(input.decidedAt)}` : ""}`,
    "",
    "## Approved baseline",
    `- Specification v${versions.spec}, SRD v${versions.srd}, SLD v${versions.sld}`,
    `- Test plan v${versions.testPlan}${versions.decisions > 0 ? `, architecture decisions v${versions.decisions}` : ""}${versions.design > 0 ? `, design v${versions.design}` : ""}`,
    "",
    `## Readiness at submission: ${input.readiness.ready ? "ready" : "NOT ready"}`,
    formatFactoryReleaseChecklist(input.readiness),
    ...(input.overrideReason ? ["", "## Override reason", input.overrideReason] : []),
    ...(input.notes ? ["", "## Release notes", input.notes] : []),
    ...(input.decisionNote ? ["", "## Approver's note", input.decisionNote] : []),
    "",
  ].join("\n");
}
