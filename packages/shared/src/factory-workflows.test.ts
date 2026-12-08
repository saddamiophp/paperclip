import { describe, expect, it } from "vitest";
import { createFactoryWorkflowSchema, factoryWorkflowDefinitionSchema, type FactoryWorkflowDefinition } from "./factory-workflows.js";

const validWorkflow: FactoryWorkflowDefinition = {
  schemaVersion: 1,
  workflowId: "6b89f55e-f57e-44d6-a7dd-7dfc29b3e1a1",
  name: "Idea to approved delivery plan",
  version: 1,
  nodes: [
    { id: "start", type: "trigger", position: { x: 0, y: 0 }, config: { triggerType: "manual" } },
    { id: "quality-check", type: "condition", position: { x: 240, y: 0 }, config: { field: "requirements.complete", operator: "equals", value: true } },
    { id: "requirements", type: "agent_task", position: { x: 480, y: -100 }, config: { role: "business_analyst", instructions: "Prepare requirements and acceptance criteria", retry: { maxAttempts: 2, initialBackoffMs: 1000 } } },
    { id: "approval", type: "approval", position: { x: 480, y: 100 }, config: { approverRole: "product_owner", instructions: "Review the proposed requirements" } },
    { id: "done", type: "end", position: { x: 720, y: 0 }, config: { outcome: "completed" } },
  ],
  edges: [
    { id: "start-to-check", source: "start", target: "quality-check" },
    { id: "check-yes", source: "quality-check", target: "requirements", label: "yes" },
    { id: "check-no", source: "quality-check", target: "approval", label: "no" },
    { id: "requirements-to-done", source: "requirements", target: "done" },
    { id: "approval-to-done", source: "approval", target: "done" },
  ],
};

describe("factoryWorkflowDefinitionSchema", () => {
  it("accepts a versioned graph with a conditional branch and approval node", () => {
    expect(factoryWorkflowDefinitionSchema.safeParse(validWorkflow).success).toBe(true);
  });

  it("applies graph validation to workflow creation payloads", () => {
    const { workflowId: _workflowId, version: _version, ...input } = validWorkflow;
    expect(createFactoryWorkflowSchema.safeParse(input).success).toBe(true);
    input.edges[1].label = "invalid";
    expect(createFactoryWorkflowSchema.safeParse(input).success).toBe(false);
  });

  it("rejects duplicate node identifiers", () => {
    const input = structuredClone(validWorkflow);
    input.nodes[1].id = "start";
    expect(factoryWorkflowDefinitionSchema.safeParse(input).success).toBe(false);
  });

  it("rejects edges that reference missing nodes", () => {
    const input = structuredClone(validWorkflow);
    input.edges[0].target = "missing";
    expect(factoryWorkflowDefinitionSchema.safeParse(input).success).toBe(false);
  });

  it("requires yes and no branches from a condition node", () => {
    const input = structuredClone(validWorkflow);
    input.edges[1].label = "approved";
    expect(factoryWorkflowDefinitionSchema.safeParse(input).success).toBe(false);
  });

  it("accepts parallel branches that converge through a join node", () => {
    const input: FactoryWorkflowDefinition = {
      schemaVersion: 1,
      workflowId: "2bd7d8c7-cb32-4b21-9ac5-9cb6b2c5e67b",
      name: "Parallel implementation",
      version: 1,
      nodes: [
        { id: "start", type: "trigger", position: { x: 0, y: 0 }, config: { triggerType: "manual" } },
        { id: "parallel", type: "parallel", position: { x: 200, y: 0 }, config: {} },
        { id: "frontend", type: "agent_task", position: { x: 420, y: -100 }, config: { role: "developer", instructions: "Implement the frontend", retry: { maxAttempts: 2, initialBackoffMs: 500 } } },
        { id: "backend", type: "agent_task", position: { x: 420, y: 100 }, config: { role: "developer", instructions: "Implement the backend", retry: { maxAttempts: 2, initialBackoffMs: 500 } } },
        { id: "join", type: "join", position: { x: 640, y: 0 }, config: { joinPolicy: "all" } },
        { id: "done", type: "end", position: { x: 840, y: 0 }, config: { outcome: "completed" } },
      ],
      edges: [
        { id: "start-parallel", source: "start", target: "parallel" },
        { id: "parallel-frontend", source: "parallel", target: "frontend" },
        { id: "parallel-backend", source: "parallel", target: "backend" },
        { id: "frontend-join", source: "frontend", target: "join" },
        { id: "backend-join", source: "backend", target: "join" },
        { id: "join-done", source: "join", target: "done" },
      ],
    };
    expect(factoryWorkflowDefinitionSchema.safeParse(input).success).toBe(true);
  });

  it("rejects cycles so retries remain bounded node policies", () => {
    const input = structuredClone(validWorkflow);
    input.edges.push({ id: "cycle", source: "done", target: "start" });
    expect(factoryWorkflowDefinitionSchema.safeParse(input).success).toBe(false);
  });

  it("rejects disconnected nodes", () => {
    const input = structuredClone(validWorkflow);
    input.nodes.push({ id: "orphan", type: "end", position: { x: 900, y: 0 }, config: { outcome: "failed" } });
    expect(factoryWorkflowDefinitionSchema.safeParse(input).success).toBe(false);
  });

  it("rejects agent tasks without bounded retry configuration", () => {
    const input = structuredClone(validWorkflow);
    const agentTask = input.nodes.find((node) => node.id === "requirements");
    if (!agentTask || agentTask.type !== "agent_task") throw new Error("Agent task fixture is missing");
    agentTask.config.retry.maxAttempts = 6;
    expect(factoryWorkflowDefinitionSchema.safeParse(input).success).toBe(false);
  });
});
