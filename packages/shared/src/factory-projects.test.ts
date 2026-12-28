import { describe, expect, it } from "vitest";
import {
  FACTORY_INTAKE_QUESTIONNAIRE,
  createFactoryRequirementSchema,
  factoryIntakeProgress,
  factoryRequirementKey,
  pruneFactoryIntakeAnswers,
  validateFactoryIntakeAnswers,
  visibleFactoryIntakeQuestions,
  type FactoryIntakeAnswers,
} from "./factory-projects.js";

const complete: FactoryIntakeAnswers = {
  problem: "Manual invoicing is slow",
  target_users: "Finance team",
  goals: "Invoices sent same day",
  project_type: "new",
  platforms: ["web"],
  needs_auth: false,
  handles_personal_data: false,
  expected_users: 50,
  availability: "99_5",
  stakeholders: "CFO",
};

describe("factory intake questionnaire", () => {
  it("has unique question ids and conditions that point at earlier questions", () => {
    const ids: string[] = [];
    for (const question of FACTORY_INTAKE_QUESTIONNAIRE.sections.flatMap((section) => section.questions)) {
      if (question.showIf) expect(ids).toContain(question.showIf.questionId);
      expect(ids).not.toContain(question.id);
      ids.push(question.id);
    }
  });

  it("shows follow-up questions only when their condition matches", () => {
    const hidden = visibleFactoryIntakeQuestions({ platforms: ["web"], needs_auth: false }).map((question) => question.id);
    expect(hidden).not.toContain("mobile_platforms");
    expect(hidden).not.toContain("auth_methods");
    const shown = visibleFactoryIntakeQuestions({ platforms: ["web", "mobile"], needs_auth: true }).map((question) => question.id);
    expect(shown).toContain("mobile_platforms");
    expect(shown).toContain("auth_methods");
  });

  it("accepts a complete intake and requires answers to visible follow-ups", () => {
    expect(validateFactoryIntakeAnswers(complete, { requireComplete: true })).toEqual([]);
    const issues = validateFactoryIntakeAnswers({ ...complete, needs_auth: true }, { requireComplete: true });
    expect(issues.map((issue) => issue.questionId)).toEqual(["auth_methods"]);
  });

  it("rejects unknown questions and malformed answers", () => {
    const issues = validateFactoryIntakeAnswers({ unknown: "x", platforms: ["tv"], expected_users: -1, target_date: "soon" });
    expect(issues.map((issue) => issue.questionId).sort()).toEqual(["expected_users", "platforms", "target_date", "unknown"]);
  });

  it("drops answers to questions hidden by a changed branch", () => {
    const pruned = pruneFactoryIntakeAnswers({ ...complete, needs_auth: false, auth_methods: ["sso"], integrations: "" });
    expect(pruned).not.toHaveProperty("auth_methods");
    expect(pruned).not.toHaveProperty("integrations");
    expect(pruned.needs_auth).toBe(false);
  });

  it("counts progress over visible required questions", () => {
    expect(factoryIntakeProgress({})).toEqual({ answered: 0, required: 10 });
    expect(factoryIntakeProgress({ ...complete, needs_auth: true })).toEqual({ answered: 10, required: 11 });
  });
});

describe("factory requirements", () => {
  it("formats stable keys", () => {
    expect(factoryRequirementKey(1)).toBe("REQ-001");
    expect(factoryRequirementKey(1234)).toBe("REQ-1234");
  });

  it("applies defaults and rejects unknown fields", () => {
    expect(createFactoryRequirementSchema.parse({ title: "Export invoices" })).toEqual({
      title: "Export invoices", description: "", kind: "functional", priority: "should", acceptanceCriteria: [],
    });
    expect(createFactoryRequirementSchema.safeParse({ title: "x", status: "approved" }).success).toBe(false);
  });
});
