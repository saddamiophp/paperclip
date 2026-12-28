import { z } from "zod";
import { extractFactoryJsonBlock, type FactorySpecStatus } from "./factory-projects.js";

/**
 * AI Software Factory — test plan and requirement traceability.
 *
 * Test cases carry stable per-project keys (TC-001, ...) and link to the REQ
 * keys they verify. The plan is approval-gated like the specification. Results
 * come from people or from delivery agents, which report them in a
 * `test-results` document on their task; the matrix shows, per requirement,
 * whether it is covered and whether its tests pass.
 */

export const FACTORY_TEST_TYPES = ["unit", "integration", "e2e", "manual", "performance", "security"] as const;
export type FactoryTestType = (typeof FACTORY_TEST_TYPES)[number];

export const FACTORY_TEST_OUTCOMES = ["passed", "failed", "blocked", "skipped"] as const;
export type FactoryTestOutcome = (typeof FACTORY_TEST_OUTCOMES)[number];

/** Same lifecycle as the specification. */
export type FactoryTestPlanStatus = FactorySpecStatus;

export const FACTORY_TEST_CASE_STATUSES = ["draft", "approved"] as const;
export type FactoryTestCaseStatus = (typeof FACTORY_TEST_CASE_STATUSES)[number];

export const MAX_FACTORY_TEST_CASES_PER_PROJECT = 1_000;

/** Issue document key delivery agents write test results to. */
export const FACTORY_TEST_RESULTS_DOCUMENT_KEY = "test-results";
/** Issue document key the drafting agent writes the test plan to. */
export const FACTORY_TEST_PLAN_DOCUMENT_KEY = "test-plan";

/** Stable key for the Nth test case of a project: TC-001, TC-002, ... */
export function factoryTestCaseKey(number: number): string {
  return `TC-${String(number).padStart(3, "0")}`;
}

const requirementKeySchema = z.string().trim().toUpperCase().regex(/^REQ-\d{3,}$/, "Use requirement keys such as REQ-001.");
const stepsSchema = z.array(z.string().trim().min(1).max(1_000)).max(30);

export const createFactoryTestCaseSchema = z.object({
  title: z.string().trim().min(1).max(200),
  type: z.enum(FACTORY_TEST_TYPES).default("integration"),
  requirementKeys: z.array(requirementKeySchema).min(1, "Link the test to at least one requirement.").max(20),
  preconditions: z.string().trim().max(2_000).default(""),
  steps: stepsSchema.default([]),
  expectedResult: z.string().trim().max(2_000).default(""),
}).strict();
export type CreateFactoryTestCaseInput = z.infer<typeof createFactoryTestCaseSchema>;

export const updateFactoryTestCaseSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  type: z.enum(FACTORY_TEST_TYPES).optional(),
  requirementKeys: z.array(requirementKeySchema).min(1).max(20).optional(),
  preconditions: z.string().trim().max(2_000).optional(),
  steps: stepsSchema.optional(),
  expectedResult: z.string().trim().max(2_000).optional(),
}).strict();
export type UpdateFactoryTestCaseInput = z.infer<typeof updateFactoryTestCaseSchema>;

export const recordFactoryTestResultSchema = z.object({
  outcome: z.enum(FACTORY_TEST_OUTCOMES),
  evidence: z.string().trim().max(5_000).optional(),
}).strict();
export type RecordFactoryTestResultInput = z.infer<typeof recordFactoryTestResultSchema>;

export const startFactoryTestPlanGenerationSchema = z.object({
  /** Optional: without it the server picks an agent by role. */
  agentId: z.string().uuid().optional(),
  feedback: z.string().trim().max(5_000).optional(),
}).strict();
export type StartFactoryTestPlanGenerationInput = z.infer<typeof startFactoryTestPlanGenerationSchema>;

// ---------------------------------------------------------------------------
// Agent documents
// ---------------------------------------------------------------------------

const text = (value: unknown, limit: number) => typeof value === "string" ? value.trim().slice(0, limit) : "";

/** Normalizes one agent-written test case; null when it has no title. */
function readDraftTestCase(item: unknown) {
  const value = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : {};
  const title = text(value.title, 200);
  if (!title) return null;
  return {
    title,
    type: (FACTORY_TEST_TYPES as readonly string[]).includes(value.type as string) ? value.type as FactoryTestType : "integration" as const,
    requirementKeys: Array.isArray(value.requirementKeys) ? value.requirementKeys : [],
    preconditions: text(value.preconditions, 2_000),
    steps: (Array.isArray(value.steps) ? value.steps : [])
      .filter((step): step is string => typeof step === "string" && step.trim().length > 0)
      .map((step) => step.trim().slice(0, 1_000))
      .slice(0, 30),
    expectedResult: text(value.expectedResult, 2_000),
  };
}

export interface FactoryTestPlanDraft {
  testCases: CreateFactoryTestCaseInput[];
  warnings: string[];
}

function asObject(raw: unknown, message: string): Record<string, unknown> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error(message);
  return raw as Record<string, unknown>;
}

/**
 * Reads an agent's test plan. Test cases without a title or without a link to
 * a known requirement are dropped with a warning; unknown REQ keys are removed.
 */
export function parseFactoryTestPlanDraft(markdown: string, knownRequirementKeys: ReadonlySet<string>): FactoryTestPlanDraft {
  const record = asObject(extractFactoryJsonBlock(markdown), "The test plan must be a JSON object with testCases.");
  const warnings: string[] = [];
  if (!Array.isArray(record.testCases)) throw new Error("The test plan has no testCases list.");
  const testCases: CreateFactoryTestCaseInput[] = [];
  record.testCases.slice(0, MAX_FACTORY_TEST_CASES_PER_PROJECT).forEach((item, index) => {
    const draft = readDraftTestCase(item);
    if (!draft) {
      warnings.push(`Ignored test case ${index + 1}: it has no title.`);
      return;
    }
    const keys = [...new Set(draft.requirementKeys
      .filter((key): key is string => typeof key === "string")
      .map((key) => key.trim().toUpperCase()))];
    const known = keys.filter((key) => knownRequirementKeys.has(key));
    const unknown = keys.filter((key) => !knownRequirementKeys.has(key));
    if (unknown.length > 0) warnings.push(`Removed unknown requirement keys from "${draft.title}": ${unknown.join(", ")}.`);
    if (known.length === 0) {
      warnings.push(`Ignored "${draft.title}": it is not linked to an approved requirement.`);
      return;
    }
    testCases.push({ ...draft, requirementKeys: known.slice(0, 20) });
  });
  return { testCases, warnings };
}

export interface FactoryTestResultReport {
  testCaseKey: string;
  outcome: FactoryTestOutcome;
  evidence: string;
}

/** Reads a delivery agent's `test-results` document: a JSON list of { testCase, outcome, evidence }. */
export function parseFactoryTestResults(
  markdown: string,
  knownTestCaseKeys: ReadonlySet<string>,
): { results: FactoryTestResultReport[]; warnings: string[] } {
  const raw = extractFactoryJsonBlock(markdown);
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { results?: unknown })?.results) ? (raw as { results: unknown[] }).results : null;
  if (!list) throw new Error("The test results must be a JSON list of { testCase, outcome, evidence }.");
  const results = new Map<string, FactoryTestResultReport>();
  const warnings: string[] = [];
  list.slice(0, MAX_FACTORY_TEST_CASES_PER_PROJECT).forEach((item, index) => {
    const value = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const key = typeof value.testCase === "string" ? value.testCase.trim().toUpperCase() : "";
    const outcome = typeof value.outcome === "string" ? value.outcome.trim().toLowerCase() : "";
    if (!knownTestCaseKeys.has(key)) {
      warnings.push(`Ignored result ${index + 1}: unknown test case "${key || "?"}".`);
      return;
    }
    if (!(FACTORY_TEST_OUTCOMES as readonly string[]).includes(outcome)) {
      warnings.push(`Ignored the result for ${key}: outcome must be passed, failed, blocked or skipped.`);
      return;
    }
    // A later entry for the same test case wins.
    results.set(key, {
      testCaseKey: key,
      outcome: outcome as FactoryTestOutcome,
      evidence: typeof value.evidence === "string" ? value.evidence.trim().slice(0, 5_000) : "",
    });
  });
  return { results: [...results.values()], warnings };
}

// ---------------------------------------------------------------------------
// Traceability
// ---------------------------------------------------------------------------

/**
 * uncovered: no test case links to the requirement.
 * not_run: covered, but no test has a result yet.
 * failing: at least one linked test's latest result failed or is blocked.
 * partial: no failures, but some linked tests have no passing result.
 * passing: every linked test's latest result passed (or was skipped).
 */
export const FACTORY_TRACE_STATUSES = ["uncovered", "not_run", "failing", "partial", "passing"] as const;
export type FactoryTraceStatus = (typeof FACTORY_TRACE_STATUSES)[number];

export interface FactoryTraceRequirement {
  key: string;
  title: string;
  priority: string;
}

export interface FactoryTraceTestCase {
  key: string;
  requirementKeys: string[];
  latestOutcome: FactoryTestOutcome | null;
}

export interface FactoryTraceRow {
  key: string;
  title: string;
  priority: string;
  testCaseKeys: string[];
  status: FactoryTraceStatus;
}

export interface FactoryTraceability {
  rows: FactoryTraceRow[];
  summary: {
    requirements: number;
    covered: number;
    passing: number;
    failing: number;
    /** Share of requirements with at least one test, 0–100. */
    coveragePercent: number;
    /** Share of requirements whose tests all pass, 0–100. */
    passPercent: number;
  };
}

export function computeFactoryTraceability(
  requirements: FactoryTraceRequirement[],
  testCases: FactoryTraceTestCase[],
): FactoryTraceability {
  // "Won't have" requirements are out of scope and need no tests.
  const inScope = requirements.filter((requirement) => requirement.priority !== "wont");
  const rows = inScope.map((requirement) => {
    const linked = testCases.filter((testCase) => testCase.requirementKeys.includes(requirement.key));
    const outcomes = linked.map((testCase) => testCase.latestOutcome);
    let status: FactoryTraceStatus;
    if (linked.length === 0) status = "uncovered";
    else if (outcomes.some((outcome) => outcome === "failed" || outcome === "blocked")) status = "failing";
    else if (outcomes.every((outcome) => outcome === null)) status = "not_run";
    else if (outcomes.every((outcome) => outcome === "passed" || outcome === "skipped")) status = "passing";
    else status = "partial";
    return { key: requirement.key, title: requirement.title, priority: requirement.priority, testCaseKeys: linked.map((testCase) => testCase.key), status };
  });
  const covered = rows.filter((row) => row.status !== "uncovered").length;
  const passing = rows.filter((row) => row.status === "passing").length;
  const percent = (value: number) => rows.length === 0 ? 0 : Math.round((value / rows.length) * 100);
  return {
    rows,
    summary: {
      requirements: rows.length,
      covered,
      passing,
      failing: rows.filter((row) => row.status === "failing").length,
      coveragePercent: percent(covered),
      passPercent: percent(passing),
    },
  };
}
