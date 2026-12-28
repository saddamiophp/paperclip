import { describe, expect, it } from "vitest";
import type { FactoryWorkflowDefinition, FactoryWorkflowNodeExecutionStatus } from "@paperclipai/shared";
import {
  evaluateCondition,
  planReadiness,
  resolveRunField,
  retryBackoffMs,
  type PlannedNodeState,
} from "./factory-workflow-engine-plan.js";

const position = { x: 0, y: 0 };
type Graph = Pick<FactoryWorkflowDefinition, "nodes" | "edges">;

function states(entries: Array<[string, FactoryWorkflowNodeExecutionStatus, Record<string, unknown>?]>) {
  return new Map<string, PlannedNodeState>(
    entries.map(([nodeId, status, output]) => [nodeId, { nodeId, status, output: output ?? null }]),
  );
}

const conditionGraph: Graph = {
  nodes: [
    { id: "start", type: "trigger", position, config: { triggerType: "manual" } },
    { id: "check", type: "condition", position, config: { field: "priority", operator: "equals", value: "high" } },
    { id: "fast", type: "parallel", position, config: {} },
    { id: "slow", type: "end", position, config: { outcome: "completed" } },
  ],
  edges: [
    { id: "e1", source: "start", target: "check" },
    { id: "e2", source: "check", target: "fast", label: "yes" },
    { id: "e3", source: "check", target: "slow", label: "no" },
  ],
};

describe("factory workflow condition evaluation", () => {
  const context = { trigger: { priority: "high", score: "7", tags: ["api", "ui"], empty: "" }, nodes: { review: { decision: "approved" } } };

  it("reads trigger fields directly or through trigger. and nodes. paths", () => {
    expect(resolveRunField("priority", context)).toBe("high");
    expect(resolveRunField("trigger.priority", context)).toBe("high");
    expect(resolveRunField("nodes.review.decision", context)).toBe("approved");
    expect(resolveRunField("missing.deep", context)).toBeUndefined();
    expect(resolveRunField("priority.__proto__", context)).toBeUndefined();
  });

  it("applies the closed operator set", () => {
    const check = (operator: Parameters<typeof evaluateCondition>[0]["operator"], field: string, value?: string | number | null) =>
      evaluateCondition({ field, operator, value }, context);
    expect(check("equals", "priority", "high")).toBe(true);
    expect(check("equals", "score", 7)).toBe(true);
    expect(check("not_equals", "priority", "low")).toBe(true);
    expect(check("contains", "tags", "api")).toBe(true);
    expect(check("contains", "priority", "ig")).toBe(true);
    expect(check("greater_than", "score", 5)).toBe(true);
    expect(check("less_than", "score", 5)).toBe(false);
    expect(check("greater_than", "priority", 5)).toBe(false);
    expect(check("is_empty", "empty")).toBe(true);
    expect(check("is_empty", "missing")).toBe(true);
    expect(check("is_not_empty", "tags")).toBe(true);
  });
});

describe("factory workflow readiness planning", () => {
  it("readies the taken condition branch and skips the other", () => {
    const yes = planReadiness(conditionGraph, states([
      ["start", "succeeded"], ["check", "succeeded", { result: true }], ["fast", "pending"], ["slow", "pending"],
    ]));
    expect(yes).toEqual([{ nodeId: "fast", status: "ready" }, { nodeId: "slow", status: "skipped" }]);
  });

  it("waits for every branch of an all-join and skips it only when every branch died", () => {
    const graph: Graph = {
      nodes: [
        { id: "split", type: "parallel", position, config: {} },
        { id: "a", type: "parallel", position, config: {} },
        { id: "b", type: "parallel", position, config: {} },
        { id: "join", type: "join", position, config: { joinPolicy: "all" } },
      ],
      edges: [
        { id: "e1", source: "split", target: "a" },
        { id: "e2", source: "split", target: "b" },
        { id: "e3", source: "a", target: "join" },
        { id: "e4", source: "b", target: "join" },
      ],
    };
    expect(planReadiness(graph, states([["split", "succeeded"], ["a", "succeeded"], ["b", "running"], ["join", "pending"]]))).toEqual([]);
    expect(planReadiness(graph, states([["split", "succeeded"], ["a", "succeeded"], ["b", "skipped"], ["join", "pending"]])))
      .toEqual([{ nodeId: "join", status: "ready" }]);
    expect(planReadiness(graph, states([["split", "succeeded"], ["a", "skipped"], ["b", "skipped"], ["join", "pending"]])))
      .toEqual([{ nodeId: "join", status: "skipped" }]);

    const anyGraph: Graph = { ...graph, nodes: graph.nodes.map((node) =>
      node.type === "join" ? { ...node, config: { joinPolicy: "any" as const } } : node) };
    expect(planReadiness(anyGraph, states([["split", "succeeded"], ["a", "succeeded"], ["b", "running"], ["join", "pending"]])))
      .toEqual([{ nodeId: "join", status: "ready" }]);
  });

  it("leaves nodes alone while their inputs are unresolved", () => {
    expect(planReadiness(conditionGraph, states([
      ["start", "succeeded"], ["check", "running"], ["fast", "pending"], ["slow", "pending"],
    ]))).toEqual([]);
  });
});

describe("factory workflow retry backoff", () => {
  it("doubles per completed attempt and is capped at one hour", () => {
    expect(retryBackoffMs(1_000, 1)).toBe(1_000);
    expect(retryBackoffMs(1_000, 2)).toBe(2_000);
    expect(retryBackoffMs(1_000, 3)).toBe(4_000);
    expect(retryBackoffMs(300_000, 5)).toBe(3_600_000);
    expect(retryBackoffMs(0, 4)).toBe(0);
  });
});
