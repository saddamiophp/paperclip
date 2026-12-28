import { z } from "zod";
import { extractFactoryJsonBlock, type FactorySpecStatus } from "./factory-projects.js";

/**
 * AI Software Factory — architecture decision records (ADRs).
 *
 * Each project keeps a decision log. Decisions carry stable keys (ADR-001, ...)
 * and may link to the REQ keys they serve. The log is approval-gated like the
 * specification, with one difference: an approved decision is never edited.
 * To change it, a new decision supersedes it; when the log is approved the old
 * decision is marked superseded. Delivery agents receive only the approved
 * decisions that are still in force.
 */

/** Same lifecycle as the specification. */
export type FactoryDecisionLogStatus = FactorySpecStatus;

export const FACTORY_DECISION_STATUSES = ["draft", "approved", "superseded"] as const;
export type FactoryDecisionStatus = (typeof FACTORY_DECISION_STATUSES)[number];

export const MAX_FACTORY_DECISIONS_PER_PROJECT = 300;

/** Issue document key the drafting agent writes decisions to, and the key agents receive them under. */
export const FACTORY_DECISIONS_DOCUMENT_KEY = "decisions";

/** Stable key for the Nth decision of a project: ADR-001, ADR-002, ... */
export function factoryDecisionKey(number: number): string {
  return `ADR-${String(number).padStart(3, "0")}`;
}

const requirementKeySchema = z.string().trim().toUpperCase().regex(/^REQ-\d{3,}$/, "Use requirement keys such as REQ-001.");
const decisionKeySchema = z.string().trim().toUpperCase().regex(/^ADR-\d{3,}$/, "Use decision keys such as ADR-001.");
const alternativesSchema = z.array(z.string().trim().min(1).max(1_000)).max(10);

export const createFactoryDecisionSchema = z.object({
  title: z.string().trim().min(1).max(200),
  context: z.string().trim().max(5_000).default(""),
  decision: z.string().trim().min(1, "Describe the decision.").max(5_000),
  consequences: z.string().trim().max(5_000).default(""),
  alternatives: alternativesSchema.default([]),
  requirementKeys: z.array(requirementKeySchema).max(20).default([]),
  /** The approved decision this one replaces. */
  supersedesKey: decisionKeySchema.nullable().default(null),
}).strict();
export type CreateFactoryDecisionInput = z.infer<typeof createFactoryDecisionSchema>;

export const updateFactoryDecisionSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  context: z.string().trim().max(5_000).optional(),
  decision: z.string().trim().min(1).max(5_000).optional(),
  consequences: z.string().trim().max(5_000).optional(),
  alternatives: alternativesSchema.optional(),
  requirementKeys: z.array(requirementKeySchema).max(20).optional(),
}).strict();
export type UpdateFactoryDecisionInput = z.infer<typeof updateFactoryDecisionSchema>;

export const startFactoryDecisionsGenerationSchema = z.object({
  /** Optional: without it the server picks an agent by role. */
  agentId: z.string().uuid().optional(),
  feedback: z.string().trim().max(5_000).optional(),
}).strict();
export type StartFactoryDecisionsGenerationInput = z.infer<typeof startFactoryDecisionsGenerationSchema>;

// ---------------------------------------------------------------------------
// Agent documents
// ---------------------------------------------------------------------------

const text = (value: unknown, limit: number) => typeof value === "string" ? value.trim().slice(0, limit) : "";
const keyList = (value: unknown) => [...new Set((Array.isArray(value) ? value : [])
  .filter((key): key is string => typeof key === "string")
  .map((key) => key.trim().toUpperCase()))];

export interface FactoryDecisionDraft {
  decisions: CreateFactoryDecisionInput[];
  warnings: string[];
}

/**
 * Reads an agent's decision log: `{ "decisions": [{ title, context, decision,
 * consequences, alternatives, requirementKeys, supersedes }] }`. Decisions
 * without a title or a decision are dropped; unknown REQ keys are removed;
 * `supersedes` is kept only when it names an approved decision.
 */
export function parseFactoryDecisionDraft(
  markdown: string,
  knownRequirementKeys: ReadonlySet<string>,
  supersedableKeys: ReadonlySet<string>,
): FactoryDecisionDraft {
  const raw = extractFactoryJsonBlock(markdown);
  const list = Array.isArray(raw) ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { decisions?: unknown }).decisions) ? (raw as { decisions: unknown[] }).decisions
      : null;
  if (!list) throw new Error("The decision log must be a JSON object with a decisions list.");
  const warnings: string[] = [];
  const decisions: CreateFactoryDecisionInput[] = [];
  const superseded = new Set<string>();
  list.slice(0, MAX_FACTORY_DECISIONS_PER_PROJECT).forEach((item, index) => {
    const value = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : {};
    const title = text(value.title, 200);
    const decision = text(value.decision, 5_000);
    if (!title || !decision) {
      warnings.push(`Ignored decision ${index + 1}: it needs a title and a decision.`);
      return;
    }
    const keys = keyList(value.requirementKeys);
    const unknown = keys.filter((key) => !knownRequirementKeys.has(key));
    if (unknown.length > 0) warnings.push(`Removed unknown requirement keys from "${title}": ${unknown.join(", ")}.`);
    let supersedesKey: string | null = typeof value.supersedes === "string" ? value.supersedes.trim().toUpperCase() : null;
    if (supersedesKey && (!supersedableKeys.has(supersedesKey) || superseded.has(supersedesKey))) {
      warnings.push(`"${title}" cannot supersede ${supersedesKey}: it is not an approved decision in force, or another decision already replaces it.`);
      supersedesKey = null;
    }
    if (supersedesKey) superseded.add(supersedesKey);
    decisions.push({
      title,
      context: text(value.context, 5_000),
      decision,
      consequences: text(value.consequences, 5_000),
      alternatives: (Array.isArray(value.alternatives) ? value.alternatives : [])
        .map((entry) => text(entry, 1_000)).filter(Boolean).slice(0, 10),
      requirementKeys: keys.filter((key) => knownRequirementKeys.has(key)).slice(0, 20),
      supersedesKey,
    });
  });
  return { decisions, warnings };
}

export interface FactoryDecisionForPrompt {
  key: string;
  title: string;
  context: string;
  decision: string;
  consequences: string;
  alternatives: string[];
  requirementKeys: string[];
  supersedesKey: string | null;
}

/** Markdown for a list of decisions, as agents and reviewers read them. */
export function formatFactoryDecisions(decisions: FactoryDecisionForPrompt[]): string {
  if (decisions.length === 0) return "_No decisions yet._";
  return decisions.map((row) => [
    `### ${row.key}: ${row.title}`,
    ...(row.supersedesKey ? [`_Supersedes ${row.supersedesKey}._`] : []),
    ...(row.requirementKeys.length > 0 ? [`Requirements: ${row.requirementKeys.join(", ")}`] : []),
    ...(row.context ? ["", `**Context.** ${row.context}`] : []),
    "",
    `**Decision.** ${row.decision}`,
    ...(row.consequences ? ["", `**Consequences.** ${row.consequences}`] : []),
    ...(row.alternatives.length > 0 ? ["", "**Alternatives considered.**", ...row.alternatives.map((entry) => `- ${entry}`)] : []),
  ].join("\n")).join("\n\n");
}
