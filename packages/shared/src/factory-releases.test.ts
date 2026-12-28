import { describe, expect, it } from "vitest";
import {
  computeFactoryReleaseReadiness,
  createFactoryReleaseSchema,
  formatFactoryReleaseReport,
  type FactoryReleaseReadinessInput,
} from "./factory-releases.js";

const ready: FactoryReleaseReadinessInput = {
  specVersion: 2,
  srdVersion: 1,
  sldVersion: 1,
  testPlanVersion: 1,
  testCaseCount: 3,
  trace: [{ key: "REQ-001", priority: "must", status: "passing" }, { key: "REQ-002", priority: "could", status: "not_run" }],
  security: { blocking: 0, unresolved: 1, awaitingVerification: 1 },
  decisions: { baselineVersion: 1, drafts: 0 },
  design: { started: false, approvedVersion: 0, pendingChanges: false },
  openTasks: 2,
  reviewsInProgress: [],
};

const check = (input: FactoryReleaseReadinessInput, key: string) => computeFactoryReleaseReadiness(input).checks.find((entry) => entry.key === key)!;

describe("factory release readiness", () => {
  it("is ready when every required check passes, whatever the advisory ones say", () => {
    const report = computeFactoryReleaseReadiness(ready);
    expect(report.ready).toBe(true);
    expect(report.checks.filter((entry) => !entry.passed).map((entry) => [entry.key, entry.level])).toEqual([
      ["other_passing", "advisory"], ["security_other", "advisory"], ["open_tasks", "advisory"],
    ]);
    expect(report.versions).toEqual({ spec: 2, srd: 1, sld: 1, testPlan: 1, decisions: 1, design: 0 });
  });

  it("blocks on untested must-haves, failing tests, open critical/high findings and missing approvals", () => {
    expect(check({ ...ready, trace: [{ key: "REQ-001", priority: "must", status: "not_run" }] }, "must_passing")).toMatchObject({ passed: false, detail: "not passing: REQ-001" });
    expect(check({ ...ready, trace: [{ key: "REQ-009", priority: "should", status: "failing" }] }, "no_failing").passed).toBe(false);
    expect(computeFactoryReleaseReadiness({ ...ready, security: { blocking: 1, unresolved: 1, awaitingVerification: 0 } }).ready).toBe(false);
    // The SLD is optional: the SRD holds the solution design.
    expect(computeFactoryReleaseReadiness({ ...ready, sldVersion: 0 }).ready).toBe(true);
    expect(computeFactoryReleaseReadiness({ ...ready, srdVersion: 0 }).ready).toBe(false);
    // An unapproved plan counts once it covers every must-have; the release sign-off reviews it.
    expect(computeFactoryReleaseReadiness({ ...ready, testPlanVersion: 0 }).ready).toBe(true);
    expect(check({ ...ready, testPlanVersion: 0, testCaseCount: 0 }, "test_plan")).toMatchObject({ passed: false, detail: "not written" });
    expect(check({ ...ready, testPlanVersion: 0, trace: [{ key: "REQ-001", priority: "must", status: "uncovered" }] }, "test_plan"))
      .toMatchObject({ passed: false, detail: "uncovered: REQ-001" });
  });

  it("only asks for design approval once a design was started", () => {
    expect(check(ready, "design").passed).toBe(true);
    expect(check({ ...ready, design: { started: true, approvedVersion: 1, pendingChanges: true } }, "design").passed).toBe(false);
  });

  it("validates versions and override reasons", () => {
    expect(createFactoryReleaseSchema.parse({ version: "1.0.0" })).toEqual({ version: "1.0.0", notes: "" });
    expect(createFactoryReleaseSchema.safeParse({ version: "1 0" }).success).toBe(false);
    expect(createFactoryReleaseSchema.safeParse({ version: "1.0.0", overrideReason: "too short" }).success).toBe(false);
  });

  it("writes a release report with the frozen readiness", () => {
    const report = formatFactoryReleaseReport({
      projectName: "Invoicing", version: "1.0.0", status: "approved", notes: "First release", readiness: computeFactoryReleaseReadiness(ready),
      overrideReason: null, decisionNote: "Ship it", requestedAt: "2026-12-01", decidedAt: "2026-12-02",
    });
    expect(report).toContain("# Release 1.0.0 — Invoicing");
    expect(report).toContain("- [x] Every must-have requirement passes its tests (required)");
    expect(report).toContain("Ship it");
  });
});
