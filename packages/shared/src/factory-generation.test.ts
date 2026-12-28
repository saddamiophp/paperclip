import { describe, expect, it } from "vitest";
import { extractFactoryJsonBlock, parseFactoryIntakeSpecDraft } from "./factory-projects.js";
import {
  FACTORY_WORKFLOW_TEMPLATE_IDS,
  buildFactoryWorkflowFromTemplate,
  suggestFactoryWorkflowTemplate,
} from "./factory-workflow-templates.js";
import { createFactoryWorkflowSchema } from "./factory-workflows.js";

const draftDocument = (json: unknown) => `## Assumptions\n- Web first.\n\n\`\`\`json\n${JSON.stringify(json, null, 2)}\n\`\`\`\n`;

describe("AI intake and specification drafts", () => {
  it("reads the last JSON block of the agent's markdown", () => {
    const markdown = "```json\n{\"answers\":{}}\n```\nrevised:\n```json\n{\"answers\":{\"problem\":\"Slow invoicing\"}}\n```";
    expect(extractFactoryJsonBlock(markdown)).toEqual({ answers: { problem: "Slow invoicing" } });
    expect(() => extractFactoryJsonBlock("No JSON here")).toThrow(/no valid JSON/);
  });

  it("keeps valid answers and requirements and reports what it dropped", () => {
    const draft = parseFactoryIntakeSpecDraft(draftDocument({
      answers: {
        problem: "Invoices take a week to approve",
        platforms: ["web", "spaceship"],
        needs_auth: true,
        auth_methods: ["sso"],
        expected_users: 250,
        favourite_colour: "blue",
        // Hidden: only asked for an existing product.
        existing_system: "Legacy PHP",
      },
      requirements: [
        { title: "Approve invoices", description: "Managers approve invoices.", kind: "functional", priority: "must", acceptanceCriteria: ["Given an invoice, a manager can approve it", 42, ""] },
        { title: "Fast pages", kind: "performance", priority: "urgent", acceptanceCriteria: "fast" },
        { description: "No title" },
      ],
    }));
    expect(draft.answers).toEqual({ problem: "Invoices take a week to approve", needs_auth: true, auth_methods: ["sso"], expected_users: 250 });
    expect(draft.requirements).toEqual([
      { title: "Approve invoices", description: "Managers approve invoices.", kind: "functional", priority: "must", acceptanceCriteria: ["Given an invoice, a manager can approve it"] },
      { title: "Fast pages", description: "", kind: "functional", priority: "should", acceptanceCriteria: [] },
    ]);
    expect(draft.warnings).toEqual(expect.arrayContaining([
      'Ignored an invalid answer to "platforms".',
      'Ignored an answer to unknown question "favourite_colour".',
      "Ignored requirement 3: it has no title.",
    ]));
  });

  it("rejects a document that is not a draft object", () => {
    expect(() => parseFactoryIntakeSpecDraft("```json\n[1,2]\n```")).toThrow(/JSON object/);
  });
});

describe("project workflow templates", () => {
  it.each(FACTORY_WORKFLOW_TEMPLATE_IDS)("builds a valid workflow from %s", (templateId) => {
    const workflow = buildFactoryWorkflowFromTemplate(templateId, "Invoice Portal delivery");
    const parsed = createFactoryWorkflowSchema.safeParse(workflow);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    expect(workflow.nodes.filter((node) => node.type === "agent_task").length).toBeGreaterThan(0);
  });

  it("suggests a template from the intake scope", () => {
    expect(suggestFactoryWorkflowTemplate({ platforms: ["web", "mobile"] })).toBe("mobile_app");
    expect(suggestFactoryWorkflowTemplate({ platforms: ["web"] })).toBe("web_app");
    expect(suggestFactoryWorkflowTemplate({ platforms: ["web"], budget_range: "under_25k" })).toBe("lean");
    expect(suggestFactoryWorkflowTemplate({ platforms: ["api"] })).toBe("api_service");
    expect(suggestFactoryWorkflowTemplate({})).toBe("lean");
  });
});
