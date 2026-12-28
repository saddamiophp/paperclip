import { describe, expect, it } from "vitest";
import {
  MAX_FACTORY_IDEA_QUESTIONS,
  answerFactoryIdeaSchema,
  parseFactoryIdeaQuestions,
  parseFactoryIdeaSrd,
  parseFactoryRetrospective,
  compareFactoryRequirements,
  pruneFactoryIdeaAnswers,
  startFactoryIdeaSchema,
} from "./factory-idea.js";

describe("parseFactoryIdeaQuestions", () => {
  it("assigns its own ids and keeps options and assumptions", () => {
    const markdown = [
      "Some notes.",
      "```json",
      JSON.stringify({ questions: [
        { id: "auth", question: "How do users sign in?", why: "Drives the auth design", options: ["Email", "SSO", 3], assumption: "Email and password" },
        { question: "Which currencies?" },
      ] }),
      "```",
    ].join("\n");
    const { questions, warnings } = parseFactoryIdeaQuestions(markdown);
    expect(warnings).toEqual([]);
    expect(questions).toEqual([
      { id: "q1", question: "How do users sign in?", why: "Drives the auth design", options: ["Email", "SSO"], assumption: "Email and password" },
      { id: "q2", question: "Which currencies?", why: "", options: [], assumption: "" },
    ]);
  });

  it("accepts a bare array and drops questions without text", () => {
    const { questions, warnings } = parseFactoryIdeaQuestions("```json\n[{\"question\":\"Mobile too?\"},{\"why\":\"x\"}]\n```");
    expect(questions.map((question) => question.id)).toEqual(["q1"]);
    expect(warnings).toHaveLength(1);
  });

  it("caps the number of questions", () => {
    const list = Array.from({ length: MAX_FACTORY_IDEA_QUESTIONS + 3 }, (_, index) => ({ question: `Question ${index}?` }));
    const { questions, warnings } = parseFactoryIdeaQuestions(`\`\`\`json\n${JSON.stringify(list)}\n\`\`\``);
    expect(questions).toHaveLength(MAX_FACTORY_IDEA_QUESTIONS);
    expect(warnings[0]).toMatch(/first 12/);
  });

  it("fails without a questions list", () => {
    expect(() => parseFactoryIdeaQuestions("no json here")).toThrow();
    expect(() => parseFactoryIdeaQuestions("```json\n{\"other\":1}\n```")).toThrow(/questions list/);
  });
});

describe("parseFactoryIdeaSrd", () => {
  it("splits the requirements block out of the readable SRD", () => {
    const markdown = [
      "# SRD",
      "## Solution design",
      "```mermaid",
      "graph TD; A-->B",
      "```",
      "Closing text.",
      "```json",
      JSON.stringify({ requirements: [{ title: "Sign in", kind: "functional", priority: "must", acceptanceCriteria: ["Works"] }, { description: "no title" }] }),
      "```",
    ].join("\n");
    const draft = parseFactoryIdeaSrd(markdown);
    expect(draft.requirements).toEqual([{ title: "Sign in", description: "", kind: "functional", priority: "must", acceptanceCriteria: ["Works"] }]);
    expect(draft.warnings).toHaveLength(1);
    expect(draft.body).toContain("```mermaid");
    expect(draft.body).toContain("Closing text.");
    expect(draft.body).not.toContain("requirements");
  });

  it("keeps the whole SRD when the JSON block is missing or broken", () => {
    const draft = parseFactoryIdeaSrd("# SRD\n```json\n{broken\n```");
    expect(draft.requirements).toEqual([]);
    expect(draft.body).toContain("{broken");
    expect(draft.warnings[0]).toMatch(/no readable requirements/);
  });
});

describe("idea inputs", () => {
  it("prunes answers to known, non-blank questions", () => {
    const questions = [{ id: "q1", question: "A?", why: "", options: [], assumption: "" }, { id: "q2", question: "B?", why: "", options: [], assumption: "" }];
    expect(pruneFactoryIdeaAnswers(questions, { q1: "  yes ", q2: "   ", q9: "stray" })).toEqual({ q1: "yes" });
  });

  it("validates the idea and answers payloads", () => {
    expect(startFactoryIdeaSchema.safeParse({ idea: "too short" }).success).toBe(false);
    expect(startFactoryIdeaSchema.safeParse({ idea: "An invoice portal where clients pay their invoices online." }).success).toBe(true);
    expect(answerFactoryIdeaSchema.safeParse({ answers: { q1: "x" }, extra: true }).success).toBe(false);
  });
});

describe("parseFactoryRetrospective", () => {
  it("splits lessons from proposals and normalizes them", () => {
    const draft = parseFactoryRetrospective([
      "# Retrospective",
      "Staging broke twice because migrations ran late.",
      "```json",
      JSON.stringify({ proposals: [
        { title: "Run migrations before deploy", skill: "deploy-app", change: "Add a migrate step first.", reason: "Staging broke twice." },
        { title: "New skill", skill: "", change: "Write a release checklist." },
        { title: "x" },
      ] }),
      "```",
    ].join("\n"));
    expect(draft.body).toBe("# Retrospective\nStaging broke twice because migrations ran late.");
    expect(draft.proposals).toEqual([
      { title: "Run migrations before deploy", skill: "deploy-app", change: "Add a migrate step first.", reason: "Staging broke twice." },
      { title: "New skill", skill: null, change: "Write a release checklist.", reason: "" },
    ]);
    expect(draft.warnings).toEqual(["Ignored proposal 3: it needs a title and a change."]);
  });

  it("keeps the lessons when there is no proposals block", () => {
    expect(parseFactoryRetrospective("All went well.")).toEqual({
      body: "All went well.", proposals: [], warnings: ["The retrospective has no proposals JSON block."],
    });
    expect(parseFactoryRetrospective("").warnings).toEqual([]);
  });
});

describe("compareFactoryRequirements", () => {
  const req = (title: string, extra: Partial<{ priority: "must" | "should"; description: string; acceptanceCriteria: string[] }> = {}) => ({
    title, description: extra.description ?? "", kind: "functional" as const, priority: extra.priority ?? "must", acceptanceCriteria: extra.acceptanceCriteria ?? ["works"],
  });

  it("matches by title and reports added, removed and changed requirements", () => {
    const result = compareFactoryRequirements(
      [req("Users can log in"), req("Export to CSV"), req("Dark mode", { priority: "should" })],
      [req("users can log in!"), req("Dark mode", { priority: "must", acceptanceCriteria: ["toggle", "persists"] }), req("Invite teammates")],
    );
    expect(result.added.map((item) => item.title)).toEqual(["Invite teammates"]);
    expect(result.removed.map((item) => item.title)).toEqual(["Export to CSV"]);
    expect(result.changed).toEqual([expect.objectContaining({ title: "Dark mode", fields: ["priority", "acceptanceCriteria"] })]);
    expect(result.unchanged).toBe(1);
  });
});
