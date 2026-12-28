import { describe, expect, it } from "vitest";
import {
  canChangeFactorySecurityStatus,
  changeFactorySecurityStatusSchema,
  factorySecurityFindingKey,
  factorySecurityFingerprint,
  formatFactoryOpenSecurityFindings,
  formatFactorySecurityReport,
  parseFactorySecurityReport,
  summarizeFactorySecurity,
} from "./factory-security.js";

const block = (value: unknown) => "Scan summary.\n```json\n" + JSON.stringify(value) + "\n```";

describe("factory security findings", () => {
  it("numbers findings and fingerprints them across scans", () => {
    expect(factorySecurityFindingKey(7)).toBe("SEC-007");
    const a = factorySecurityFingerprint({ category: "injection", title: "SQL  injection", location: "API/Search" });
    const b = factorySecurityFingerprint({ category: "injection", title: "sql injection ", location: "api/search" });
    expect(a).toBe(b);
    expect(factorySecurityFingerprint({ fingerprint: "CVE-2024-1234", category: "dependency", title: "x", location: "" })).toBe("cve-2024-1234");
  });

  it("lets agents only start or finish work, and people verify and dismiss", () => {
    expect(canChangeFactorySecurityStatus("open", "fixed", "agent")).toBe(true);
    expect(canChangeFactorySecurityStatus("in_progress", "fixed", "agent")).toBe(true);
    expect(canChangeFactorySecurityStatus("fixed", "verified", "agent")).toBe(false);
    expect(canChangeFactorySecurityStatus("open", "false_positive", "agent")).toBe(false);
    expect(canChangeFactorySecurityStatus("verified", "fixed", "agent")).toBe(false);
    // A re-check may reopen a fix that does not hold, but never verify or reopen a verified one.
    expect(canChangeFactorySecurityStatus("fixed", "open", "agent")).toBe(true);
    expect(canChangeFactorySecurityStatus("verified", "open", "agent")).toBe(false);
    expect(canChangeFactorySecurityStatus("accepted_risk", "open", "agent")).toBe(false);

    expect(canChangeFactorySecurityStatus("fixed", "verified", "user")).toBe(true);
    expect(canChangeFactorySecurityStatus("open", "verified", "user")).toBe(false);
    expect(canChangeFactorySecurityStatus("open", "false_positive", "user")).toBe(true);
    expect(canChangeFactorySecurityStatus("verified", "open", "user")).toBe(true);
    expect(canChangeFactorySecurityStatus("verified", "fixed", "user")).toBe(false);
    expect(canChangeFactorySecurityStatus("open", "accepted_risk", "user")).toBe(false);
    expect(canChangeFactorySecurityStatus("risk_review", "open", "user")).toBe(false);
  });

  it("requires a note to verify a fix or dismiss a finding", () => {
    expect(changeFactorySecurityStatusSchema.safeParse({ status: "verified" }).success).toBe(false);
    expect(changeFactorySecurityStatusSchema.safeParse({ status: "false_positive", note: "Test fixture only" }).success).toBe(true);
    expect(changeFactorySecurityStatusSchema.safeParse({ status: "fixed" }).success).toBe(true);
    expect(changeFactorySecurityStatusSchema.safeParse({ status: "fixed", url: "javascript:alert(1)" }).success).toBe(false);
    expect(changeFactorySecurityStatusSchema.safeParse({ status: "fixed", url: "https://ci.example.com/run/1" }).success).toBe(true);
  });

  it("reads an agent's report of new findings and updates", () => {
    const { reports, warnings } = parseFactorySecurityReport(block({
      findings: [
        { title: "SQL injection in search", severity: "HIGH", category: "Injection", location: "api/search", requirementKeys: ["REQ-001", "REQ-404"], evidence: "sqlmap" },
        { title: "Verbose errors", severity: "Low", category: "something-else" },
        { finding: "sec-001", status: "fixed", evidence: "PR #12" },
        { finding: "SEC-001", status: "verified", evidence: "self-check" },
        { finding: "SEC-999", status: "fixed" },
        { title: "No severity" },
        { finding: "SEC-001" },
      ],
    }), new Set(["SEC-001"]), new Set(["REQ-001"]));
    expect(reports).toEqual([
      expect.objectContaining({ kind: "new", title: "SQL injection in search", severity: "high", category: "injection", requirementKeys: ["REQ-001"], evidence: "sqlmap", fingerprint: "injection|sql injection in search|api/search" }),
      expect.objectContaining({ kind: "new", title: "Verbose errors", severity: "low", category: "other" }),
      { kind: "update", findingKey: "SEC-001", status: "fixed", evidence: "PR #12" },
      { kind: "update", findingKey: "SEC-001", status: null, evidence: "self-check" },
    ]);
    expect(warnings).toEqual([
      'Removed unknown requirement keys from "SQL injection in search": REQ-404.',
      "Ignored the status of SEC-001: agents can only set in_progress, fixed, or open (to reopen a fix that does not hold).",
      'Ignored entry 5: unknown finding "SEC-999".',
      expect.stringContaining("Ignored entry 6: a new finding needs a title and a severity"),
      "Ignored entry 7: an update to SEC-001 needs a status or evidence.",
    ]);
    expect(() => parseFactorySecurityReport(block({ notes: [] }), new Set(), new Set())).toThrow(/findings list/);
  });

  it("summarises release blockers and formats findings and the evidence report", () => {
    const findings = [
      { key: "SEC-002", title: "Weak TLS", severity: "medium" as const, category: "cryptography" as const, status: "open" as const, location: "", description: "", recommendation: "", requirementKeys: [] },
      { key: "SEC-001", title: "SQL injection", severity: "critical" as const, category: "injection" as const, status: "fixed" as const, location: "api/search", description: "Raw SQL", recommendation: "Bind params", requirementKeys: ["REQ-001"] },
      { key: "SEC-003", title: "Old lib", severity: "high" as const, category: "dependency" as const, status: "accepted_risk" as const, location: "", description: "", recommendation: "", requirementKeys: [], riskRationale: "Not reachable" },
    ];
    expect(summarizeFactorySecurity(findings)).toEqual({
      total: 3, unresolved: 2, blocking: 1, awaitingVerification: 1,
      unresolvedBySeverity: { critical: 1, high: 0, medium: 1, low: 0, info: 0 },
    });
    const open = formatFactoryOpenSecurityFindings(findings);
    expect(open.indexOf("SEC-001")).toBeLessThan(open.indexOf("SEC-002"));
    expect(open).not.toContain("SEC-003");
    const report = formatFactorySecurityReport({
      projectName: "Invoicing",
      generatedAt: "2026-12-18T10:00:00Z",
      findings: findings.map((finding) => ({ ...finding, events: [{ type: "status_changed" as const, fromStatus: "open", toStatus: "fixed", note: "PR #12", url: null, actor: "QA agent", createdAt: "2026-12-18T09:00:00Z" }] })),
    });
    expect(report).toContain("# Security evidence report: Invoicing");
    expect(report).toContain("3 (2 unresolved, 1 critical/high unresolved)");
    expect(report).toContain("2026-12-18 09:00 UTC · QA agent · open → fixed: PR #12");
    expect(report).toContain("**Risk acceptance rationale.** Not reachable");
  });
});
