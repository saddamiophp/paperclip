import { describe, expect, it } from "vitest";
import {
  createFactoryDecisionSchema,
  factoryDecisionKey,
  formatFactoryDecisions,
  parseFactoryDecisionDraft,
} from "./factory-decisions.js";

const block = (value: unknown) => "Architecture notes.\n```json\n" + JSON.stringify(value) + "\n```";

describe("factory architecture decisions", () => {
  it("numbers decisions with stable ADR keys", () => {
    expect([factoryDecisionKey(1), factoryDecisionKey(42), factoryDecisionKey(1234)]).toEqual(["ADR-001", "ADR-042", "ADR-1234"]);
  });

  it("validates a decision and normalises its keys", () => {
    const parsed = createFactoryDecisionSchema.parse({ title: "Use PostgreSQL", decision: "PostgreSQL 16", requirementKeys: ["req-001"], supersedesKey: "adr-002" });
    expect(parsed).toMatchObject({ context: "", consequences: "", alternatives: [], requirementKeys: ["REQ-001"], supersedesKey: "ADR-002" });
    expect(createFactoryDecisionSchema.safeParse({ title: "No decision", decision: "" }).success).toBe(false);
    expect(createFactoryDecisionSchema.safeParse({ title: "Bad key", decision: "x", requirementKeys: ["FOO"] }).success).toBe(false);
  });

  it("reads an agent's decisions and drops what it cannot trust", () => {
    const draft = parseFactoryDecisionDraft(block({
      decisions: [
        { title: "Use PostgreSQL", context: "Invoices are relational", decision: "PostgreSQL 16 on RDS", consequences: "Needs backups", alternatives: ["MongoDB: weak joins", 3], requirementKeys: ["REQ-001", "REQ-777"] },
        { title: "Move to Aurora", decision: "Aurora Serverless", supersedes: "adr-001" },
        { title: "Replace a ghost", decision: "x", supersedes: "ADR-009" },
        { title: "Second replacement", decision: "y", supersedes: "ADR-001" },
        { title: "No decision text" },
      ],
    }), new Set(["REQ-001"]), new Set(["ADR-001"]));

    expect(draft.decisions.map((row) => [row.title, row.requirementKeys, row.supersedesKey])).toEqual([
      ["Use PostgreSQL", ["REQ-001"], null],
      ["Move to Aurora", [], "ADR-001"],
      ["Replace a ghost", [], null],
      ["Second replacement", [], null],
    ]);
    expect(draft.decisions[0]!.alternatives).toEqual(["MongoDB: weak joins"]);
    expect(draft.warnings).toEqual([
      'Removed unknown requirement keys from "Use PostgreSQL": REQ-777.',
      expect.stringContaining('"Replace a ghost" cannot supersede ADR-009'),
      expect.stringContaining('"Second replacement" cannot supersede ADR-001'),
      "Ignored decision 5: it needs a title and a decision.",
    ]);
  });

  it("accepts a bare list and rejects a document without decisions", () => {
    expect(parseFactoryDecisionDraft(block([{ title: "A", decision: "B" }]), new Set(), new Set()).decisions).toHaveLength(1);
    expect(() => parseFactoryDecisionDraft(block({ notes: "none" }), new Set(), new Set())).toThrow(/decisions list/);
  });

  it("formats decisions as markdown for agents and reviewers", () => {
    const markdown = formatFactoryDecisions([{
      key: "ADR-002", title: "Move to Aurora", context: "", decision: "Aurora Serverless", consequences: "Cost varies",
      alternatives: ["Stay on RDS"], requirementKeys: ["REQ-001"], supersedesKey: "ADR-001",
    }]);
    expect(markdown).toContain("### ADR-002: Move to Aurora");
    expect(markdown).toContain("_Supersedes ADR-001._");
    expect(markdown).toContain("**Decision.** Aurora Serverless");
    expect(markdown).toContain("- Stay on RDS");
    expect(formatFactoryDecisions([])).toBe("_No decisions yet._");
  });
});
