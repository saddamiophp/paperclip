import { z } from "zod";
import { extractFactoryJsonBlock } from "./factory-projects.js";

/**
 * AI Software Factory — security findings and their evidence trail.
 *
 * Findings carry stable per-project keys (SEC-001, ...). Every report, status
 * change and piece of evidence is an append-only event, so the register doubles
 * as compliance evidence. Agents report findings in a `security-findings`
 * document on their task and may mark their own work in progress or fixed;
 * only people verify a fix or dismiss a false positive, and accepting a risk
 * needs a board approval.
 */

export const FACTORY_SECURITY_SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type FactorySecuritySeverity = (typeof FACTORY_SECURITY_SEVERITIES)[number];

export const FACTORY_SECURITY_CATEGORIES = [
  "injection",
  "authentication",
  "access_control",
  "cryptography",
  "data_exposure",
  "dependency",
  "configuration",
  "logging",
  "other",
] as const;
export type FactorySecurityCategory = (typeof FACTORY_SECURITY_CATEGORIES)[number];

export const FACTORY_SECURITY_STATUSES = [
  "open",
  "in_progress",
  "fixed",
  "verified",
  "risk_review",
  "accepted_risk",
  "false_positive",
] as const;
export type FactorySecurityStatus = (typeof FACTORY_SECURITY_STATUSES)[number];

/** Closed for good: a verified fix, an approved risk, or a dismissed report. */
export const FACTORY_SECURITY_RESOLVED_STATUSES: readonly FactorySecurityStatus[] = ["verified", "accepted_risk", "false_positive"];
/** Severities that block a release while unresolved. */
export const FACTORY_SECURITY_BLOCKING_SEVERITIES: readonly FactorySecuritySeverity[] = ["critical", "high"];

export const FACTORY_SECURITY_EVENT_TYPES = ["reported", "reported_again", "status_changed", "evidence", "updated"] as const;
export type FactorySecurityEventType = (typeof FACTORY_SECURITY_EVENT_TYPES)[number];

export const MAX_FACTORY_SECURITY_FINDINGS_PER_PROJECT = 2_000;

/** Issue document key agents report findings in. */
export const FACTORY_SECURITY_FINDINGS_DOCUMENT_KEY = "security-findings";
/** Issue document key the unresolved findings are attached to delivery tasks under. */
export const FACTORY_OPEN_SECURITY_FINDINGS_DOCUMENT_KEY = "open-security-findings";

/** Stable key for the Nth finding of a project: SEC-001, SEC-002, ... */
export function factorySecurityFindingKey(number: number): string {
  return `SEC-${String(number).padStart(3, "0")}`;
}

export function isFactorySecurityResolved(status: FactorySecurityStatus): boolean {
  return FACTORY_SECURITY_RESOLVED_STATUSES.includes(status);
}

/** Identity of a finding across repeated scans: the agent's fingerprint, or category, title and location. */
export function factorySecurityFingerprint(input: { fingerprint?: string | null; category: string; title: string; location: string }): string {
  const explicit = input.fingerprint?.trim().toLowerCase();
  if (explicit) return explicit.slice(0, 300);
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  return `${input.category}|${normalize(input.title)}|${normalize(input.location)}`.slice(0, 600);
}

const requirementKeySchema = z.string().trim().toUpperCase().regex(/^REQ-\d{3,}$/, "Use requirement keys such as REQ-001.");
/** Evidence links are rendered as links, so only web URLs are accepted (no javascript: or data: links). */
const urlSchema = z.string().trim().max(2_000).url().refine((value) => /^https?:\/\//i.test(value), "Use an http or https link.");

export const createFactorySecurityFindingSchema = z.object({
  title: z.string().trim().min(1).max(200),
  severity: z.enum(FACTORY_SECURITY_SEVERITIES),
  category: z.enum(FACTORY_SECURITY_CATEGORIES).default("other"),
  description: z.string().trim().max(10_000).default(""),
  location: z.string().trim().max(500).default(""),
  recommendation: z.string().trim().max(5_000).default(""),
  requirementKeys: z.array(requirementKeySchema).max(20).default([]),
}).strict();
export type CreateFactorySecurityFindingInput = z.infer<typeof createFactorySecurityFindingSchema>;

export const updateFactorySecurityFindingSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  severity: z.enum(FACTORY_SECURITY_SEVERITIES).optional(),
  category: z.enum(FACTORY_SECURITY_CATEGORIES).optional(),
  description: z.string().trim().max(10_000).optional(),
  location: z.string().trim().max(500).optional(),
  recommendation: z.string().trim().max(5_000).optional(),
  requirementKeys: z.array(requirementKeySchema).max(20).optional(),
}).strict();
export type UpdateFactorySecurityFindingInput = z.infer<typeof updateFactorySecurityFindingSchema>;

/** Status changes a person can make directly; accepting a risk goes through an approval instead. */
export const FACTORY_SECURITY_MANUAL_STATUSES = ["open", "in_progress", "fixed", "verified", "false_positive"] as const;
export type FactorySecurityManualStatus = (typeof FACTORY_SECURITY_MANUAL_STATUSES)[number];

export const changeFactorySecurityStatusSchema = z.object({
  status: z.enum(FACTORY_SECURITY_MANUAL_STATUSES),
  note: z.string().trim().max(5_000).default(""),
  url: urlSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if ((value.status === "false_positive" || value.status === "verified") && value.note.length === 0) {
    ctx.addIssue({ code: "custom", path: ["note"], message: value.status === "verified" ? "Describe how the fix was verified." : "Explain why this is a false positive." });
  }
});
export type ChangeFactorySecurityStatusInput = z.infer<typeof changeFactorySecurityStatusSchema>;

export const addFactorySecurityEvidenceSchema = z.object({
  note: z.string().trim().min(1).max(5_000),
  url: urlSchema.optional(),
}).strict();
export type AddFactorySecurityEvidenceInput = z.infer<typeof addFactorySecurityEvidenceSchema>;

export const requestFactorySecurityRiskAcceptanceSchema = z.object({
  rationale: z.string().trim().min(20, "Explain why the risk is acceptable and what mitigates it.").max(5_000),
}).strict();
export type RequestFactorySecurityRiskAcceptanceInput = z.infer<typeof requestFactorySecurityRiskAcceptanceSchema>;

export const startFactorySecurityReviewSchema = z.object({
  /** Optional: without it the server picks an agent by role. */
  agentId: z.string().uuid().optional(),
  feedback: z.string().trim().max(5_000).optional(),
}).strict();
export type StartFactorySecurityReviewInput = z.infer<typeof startFactorySecurityReviewSchema>;

/**
 * Whether a status change is allowed. Agents may start or finish work on a
 * finding, and reopen a fix that a re-check found does not hold; verifying a
 * fix and dismissing a report are people's calls.
 */
/** Roles, in order of preference, for fixing a finding: infrastructure and supply-chain work goes to DevOps first. */
export function factorySecurityFixRoles(category: FactorySecurityCategory): readonly string[] {
  return category === "configuration" || category === "dependency" || category === "logging"
    ? ["devops", "engineer", "cto", "general"]
    : ["engineer", "cto", "devops", "general"];
}

/** Roles, in order of preference, for re-checking a fix. */
export const FACTORY_SECURITY_CHECK_ROLES = ["security", "cto", "qa", "engineer", "general"] as const;

/** Findings open for fixing by an agent. */
export function isFactorySecurityFixable(status: FactorySecurityStatus): boolean {
  return status === "open" || status === "in_progress";
}

export function canChangeFactorySecurityStatus(from: FactorySecurityStatus, to: FactorySecurityStatus, by: "agent" | "user"): boolean {
  if (from === to || from === "risk_review" || to === "risk_review" || to === "accepted_risk") return false;
  if (by === "agent") {
    return ((to === "in_progress" || to === "fixed") && (from === "open" || from === "in_progress")) || (to === "open" && from === "fixed");
  }
  if (to === "verified") return from === "fixed";
  if (to === "open") return true;
  return !isFactorySecurityResolved(from) || from === "false_positive";
}

// ---------------------------------------------------------------------------
// Agent documents
// ---------------------------------------------------------------------------

export interface FactorySecurityNewFindingReport extends CreateFactorySecurityFindingInput {
  kind: "new";
  fingerprint: string;
  evidence: string;
}

export interface FactorySecurityUpdateReport {
  kind: "update";
  findingKey: string;
  status: "open" | "in_progress" | "fixed" | null;
  evidence: string;
}

export type FactorySecurityReport = FactorySecurityNewFindingReport | FactorySecurityUpdateReport;

const text = (value: unknown, limit: number) => typeof value === "string" ? value.trim().slice(0, limit) : "";
const pick = <T extends string>(value: unknown, allowed: readonly T[]): T | null => {
  const normalized = typeof value === "string" ? value.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
  return (allowed as readonly string[]).includes(normalized) ? normalized as T : null;
};

/**
 * Reads an agent's `security-findings` document: `{ "findings": [...] }` or a
 * bare list. An entry with `finding: "SEC-001"` updates a known finding (status
 * in_progress or fixed, plus evidence); any other entry reports a finding.
 */
export function parseFactorySecurityReport(
  markdown: string,
  knownFindingKeys: ReadonlySet<string>,
  knownRequirementKeys: ReadonlySet<string>,
): { reports: FactorySecurityReport[]; warnings: string[] } {
  const raw = extractFactoryJsonBlock(markdown);
  const list = Array.isArray(raw) ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { findings?: unknown }).findings) ? (raw as { findings: unknown[] }).findings
      : null;
  if (!list) throw new Error("The security report must be a JSON object with a findings list.");
  const reports: FactorySecurityReport[] = [];
  const warnings: string[] = [];
  list.slice(0, 200).forEach((item, index) => {
    const value = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : {};
    const evidence = text(value.evidence, 5_000);
    const findingKey = text(value.finding, 20).toUpperCase();
    if (findingKey) {
      if (!knownFindingKeys.has(findingKey)) {
        warnings.push(`Ignored entry ${index + 1}: unknown finding "${findingKey}".`);
        return;
      }
      const status = pick(value.status, ["open", "in_progress", "fixed"] as const);
      if (value.status !== undefined && value.status !== null && !status) {
        warnings.push(`Ignored the status of ${findingKey}: agents can only set in_progress, fixed, or open (to reopen a fix that does not hold).`);
      }
      if (!status && !evidence) {
        warnings.push(`Ignored entry ${index + 1}: an update to ${findingKey} needs a status or evidence.`);
        return;
      }
      reports.push({ kind: "update", findingKey, status, evidence });
      return;
    }
    const title = text(value.title, 200);
    const severity = pick(value.severity, FACTORY_SECURITY_SEVERITIES);
    if (!title || !severity) {
      warnings.push(`Ignored entry ${index + 1}: a new finding needs a title and a severity (${FACTORY_SECURITY_SEVERITIES.join(", ")}).`);
      return;
    }
    const category = pick(value.category, FACTORY_SECURITY_CATEGORIES) ?? "other";
    const location = text(value.location, 500);
    const requirementKeys = [...new Set((Array.isArray(value.requirementKeys) ? value.requirementKeys : [])
      .filter((key): key is string => typeof key === "string")
      .map((key) => key.trim().toUpperCase()))];
    const unknown = requirementKeys.filter((key) => !knownRequirementKeys.has(key));
    if (unknown.length > 0) warnings.push(`Removed unknown requirement keys from "${title}": ${unknown.join(", ")}.`);
    reports.push({
      kind: "new",
      title,
      severity,
      category,
      description: text(value.description, 10_000),
      location,
      recommendation: text(value.recommendation, 5_000),
      requirementKeys: requirementKeys.filter((key) => knownRequirementKeys.has(key)).slice(0, 20),
      fingerprint: factorySecurityFingerprint({ fingerprint: text(value.fingerprint, 300), category, title, location }),
      evidence,
    });
  });
  return { reports, warnings };
}

// ---------------------------------------------------------------------------
// Summaries and reports
// ---------------------------------------------------------------------------

export interface FactorySecuritySummary {
  total: number;
  unresolved: number;
  unresolvedBySeverity: Record<FactorySecuritySeverity, number>;
  /** Unresolved critical and high findings. */
  blocking: number;
  awaitingVerification: number;
}

export function summarizeFactorySecurity(findings: Array<{ severity: FactorySecuritySeverity; status: FactorySecurityStatus }>): FactorySecuritySummary {
  const unresolvedBySeverity = Object.fromEntries(FACTORY_SECURITY_SEVERITIES.map((severity) => [severity, 0])) as Record<FactorySecuritySeverity, number>;
  let unresolved = 0;
  for (const finding of findings) {
    if (isFactorySecurityResolved(finding.status)) continue;
    unresolved += 1;
    unresolvedBySeverity[finding.severity] += 1;
  }
  return {
    total: findings.length,
    unresolved,
    unresolvedBySeverity,
    blocking: FACTORY_SECURITY_BLOCKING_SEVERITIES.reduce((sum, severity) => sum + unresolvedBySeverity[severity], 0),
    awaitingVerification: findings.filter((finding) => finding.status === "fixed").length,
  };
}

export interface FactorySecurityFindingForReport {
  key: string;
  title: string;
  severity: FactorySecuritySeverity;
  category: FactorySecurityCategory;
  status: FactorySecurityStatus;
  location: string;
  description: string;
  recommendation: string;
  requirementKeys: string[];
  riskRationale?: string | null;
}

export interface FactorySecurityEventForReport {
  type: FactorySecurityEventType;
  fromStatus: string | null;
  toStatus: string | null;
  note: string;
  url: string | null;
  actor: string;
  createdAt: string | Date;
}

const STATUS_LABELS: Record<FactorySecurityStatus, string> = {
  open: "open",
  in_progress: "in progress",
  fixed: "fixed, awaiting verification",
  verified: "verified",
  risk_review: "risk acceptance in review",
  accepted_risk: "risk accepted",
  false_positive: "false positive",
};

const SEVERITY_ORDER = new Map(FACTORY_SECURITY_SEVERITIES.map((severity, index) => [severity, index]));

function sortFindings<T extends { severity: FactorySecuritySeverity; key: string }>(findings: T[]): T[] {
  return [...findings].sort((a, b) => SEVERITY_ORDER.get(a.severity)! - SEVERITY_ORDER.get(b.severity)! || a.key.localeCompare(b.key));
}

/** The unresolved findings, as delivery agents receive them. */
export function formatFactoryOpenSecurityFindings(findings: FactorySecurityFindingForReport[]): string {
  const open = sortFindings(findings.filter((finding) => !isFactorySecurityResolved(finding.status)));
  if (open.length === 0) return "_No unresolved security findings._";
  return open.map((finding) => [
    `### ${finding.key} [${finding.severity}] ${finding.title}`,
    `Status: ${STATUS_LABELS[finding.status]} · Category: ${finding.category.replace(/_/g, " ")}${finding.location ? ` · Location: ${finding.location}` : ""}`,
    ...(finding.description ? ["", finding.description] : []),
    ...(finding.recommendation ? ["", `**Recommendation.** ${finding.recommendation}`] : []),
  ].join("\n")).join("\n\n");
}

/** Markdown evidence report for compliance: every finding with its full event trail. */
export function formatFactorySecurityReport(input: {
  projectName: string;
  generatedAt: string | Date;
  findings: Array<FactorySecurityFindingForReport & { events: FactorySecurityEventForReport[] }>;
}): string {
  const summary = summarizeFactorySecurity(input.findings);
  const date = (value: string | Date) => new Date(value).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  return [
    `# Security evidence report: ${input.projectName}`,
    "",
    `Generated ${date(input.generatedAt)}.`,
    "",
    `- Findings: ${summary.total} (${summary.unresolved} unresolved, ${summary.blocking} critical/high unresolved)`,
    `- Unresolved by severity: ${FACTORY_SECURITY_SEVERITIES.map((severity) => `${severity} ${summary.unresolvedBySeverity[severity]}`).join(", ")}`,
    `- Fixed and awaiting verification: ${summary.awaitingVerification}`,
    "",
    ...sortFindings(input.findings).flatMap((finding) => [
      `## ${finding.key}: ${finding.title}`,
      "",
      `| Severity | Category | Status | Location | Requirements |`,
      `| --- | --- | --- | --- | --- |`,
      `| ${finding.severity} | ${finding.category.replace(/_/g, " ")} | ${STATUS_LABELS[finding.status]} | ${finding.location || "—"} | ${finding.requirementKeys.join(", ") || "—"} |`,
      ...(finding.description ? ["", finding.description] : []),
      ...(finding.recommendation ? ["", `**Recommendation.** ${finding.recommendation}`] : []),
      ...(finding.riskRationale ? ["", `**Risk acceptance rationale.** ${finding.riskRationale}`] : []),
      "",
      "**Evidence trail**",
      "",
      ...finding.events.map((event) => {
        const change = event.type === "status_changed" && event.toStatus ? `${event.fromStatus ?? "?"} → ${event.toStatus}` : event.type.replace(/_/g, " ");
        return `- ${date(event.createdAt)} · ${event.actor} · ${change}${event.note ? `: ${event.note}` : ""}${event.url ? ` (${event.url})` : ""}`;
      }),
      "",
    ]),
  ].join("\n");
}
