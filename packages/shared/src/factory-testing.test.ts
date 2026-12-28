import { describe, expect, it } from "vitest";
import {
  computeFactoryTraceability,
  createFactoryTestCaseSchema,
  factoryTestCaseKey,
  parseFactoryTestPlanDraft,
  parseFactoryTestResults,
} from "./factory-testing.js";

const json = (value: unknown) => `Strategy notes.\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

describe("factory test plan contracts", () => {
  it("keys test cases and requires a requirement link", () => {
    expect(factoryTestCaseKey(7)).toBe("TC-007");
    expect(createFactoryTestCaseSchema.safeParse({ title: "x", requirementKeys: [] }).success).toBe(false);
    expect(createFactoryTestCaseSchema.parse({ title: "x", requirementKeys: ["req-001"] }).requirementKeys).toEqual(["REQ-001"]);
    expect(createFactoryTestCaseSchema.safeParse({ title: "x", requirementKeys: ["FOO"] }).success).toBe(false);
  });

  it("reads an agent's test plan and drops cases without a known requirement", () => {
    const draft = parseFactoryTestPlanDraft(json({
      testCases: [
        { title: "Approve invoice", type: "e2e", requirementKeys: ["req-001", "REQ-099"], steps: ["Open", 3, "Approve"], expectedResult: "Approved" },
        { title: "Orphan", requirementKeys: ["REQ-404"] },
        { type: "unit", requirementKeys: ["REQ-001"] },
        { title: "Weird type", type: "smoke", requirementKeys: ["REQ-002"] },
      ],
    }), new Set(["REQ-001", "REQ-002"]));
    expect(draft.testCases).toEqual([
      { title: "Approve invoice", type: "e2e", requirementKeys: ["REQ-001"], preconditions: "", steps: ["Open", "Approve"], expectedResult: "Approved" },
      { title: "Weird type", type: "integration", requirementKeys: ["REQ-002"], preconditions: "", steps: [], expectedResult: "" },
    ]);
    expect(draft.warnings).toEqual([
      'Removed unknown requirement keys from "Approve invoice": REQ-099.',
      'Removed unknown requirement keys from "Orphan": REQ-404.',
      'Ignored "Orphan": it is not linked to an approved requirement.',
      "Ignored test case 3: it has no title.",
    ]);
    expect(() => parseFactoryTestPlanDraft(json({ cases: [] }), new Set())).toThrow(/testCases/);
  });

  it("reads reported results, keeping the last entry per test case", () => {
    const parsed = parseFactoryTestResults(json([
      { testCase: "tc-001", outcome: "FAILED", evidence: "first run" },
      { testCase: "TC-001", outcome: "passed", evidence: "re-run" },
      { testCase: "TC-002", outcome: "flaky" },
      { testCase: "TC-404", outcome: "passed" },
    ]), new Set(["TC-001", "TC-002"]));
    expect(parsed.results).toEqual([{ testCaseKey: "TC-001", outcome: "passed", evidence: "re-run" }]);
    expect(parsed.warnings).toHaveLength(2);
    expect(parseFactoryTestResults(json({ results: [{ testCase: "TC-002", outcome: "blocked" }] }), new Set(["TC-002"])).results)
      .toEqual([{ testCaseKey: "TC-002", outcome: "blocked", evidence: "" }]);
  });

  it("traces each requirement to its tests and their latest outcomes", () => {
    const trace = computeFactoryTraceability(
      [
        { key: "REQ-001", title: "Create", priority: "must" },
        { key: "REQ-002", title: "Approve", priority: "must" },
        { key: "REQ-003", title: "Export", priority: "should" },
        { key: "REQ-004", title: "Email", priority: "could" },
        { key: "REQ-005", title: "Mobile", priority: "wont" },
        { key: "REQ-006", title: "Audit", priority: "should" },
      ],
      [
        { key: "TC-001", requirementKeys: ["REQ-001", "REQ-002"], latestOutcome: "passed" },
        { key: "TC-002", requirementKeys: ["REQ-002"], latestOutcome: "failed" },
        { key: "TC-003", requirementKeys: ["REQ-003"], latestOutcome: null },
        { key: "TC-004", requirementKeys: ["REQ-006"], latestOutcome: "passed" },
        { key: "TC-005", requirementKeys: ["REQ-006"], latestOutcome: null },
      ],
    );
    expect(trace.rows.map((row) => [row.key, row.status])).toEqual([
      ["REQ-001", "passing"], ["REQ-002", "failing"], ["REQ-003", "not_run"], ["REQ-004", "uncovered"], ["REQ-006", "partial"],
    ]);
    expect(trace.summary).toEqual({ requirements: 5, covered: 4, passing: 1, failing: 1, coveragePercent: 80, passPercent: 20 });
  });
});
