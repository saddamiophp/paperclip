import { describe, expect, it } from "vitest";
import type { FactoryWorkflowNode } from "@paperclipai/shared";
import {
  connectFactoryWorkflowNodes,
  createFactoryWorkflowNode,
  createStarterFactoryWorkflow,
  factoryWorkflowNodesOverlap,
  layoutFactoryWorkflow,
  moveFactoryWorkflowNode,
  removeFactoryWorkflowNode,
  validateFactoryWorkflow,
} from "./workflow-editor.js";

describe("workflow editor graph helpers", () => {
  it("creates a starter graph that passes the shared workflow contract", () => {
    const workflow = createStarterFactoryWorkflow("6b89f55e-f57e-44d6-a7dd-7dfc29b3e1a1");
    expect(validateFactoryWorkflow(workflow)).toEqual([]);
    expect(workflow.nodes.map((node) => node.type)).toEqual(["trigger", "agent_task", "approval", "end"]);
  });

  it("creates each supported node with valid default configuration", () => {
    const types: FactoryWorkflowNode["type"][] = ["trigger", "agent_task", "approval", "condition", "parallel", "join", "end"];
    for (const type of types) {
      const node = createFactoryWorkflowNode(type, `node-${type}`, { x: 10, y: 20 });
      expect(node.type).toBe(type);
      expect(node.position).toEqual({ x: 10, y: 20 });
    }
  });

  it("moves only the selected node", () => {
    const workflow = createStarterFactoryWorkflow("6b89f55e-f57e-44d6-a7dd-7dfc29b3e1a1");
    const moved = moveFactoryWorkflowNode(workflow.nodes, "requirements", { x: 500, y: 250 });
    expect(moved.find((node) => node.id === "requirements")?.position).toEqual({ x: 500, y: 250 });
    expect(moved.find((node) => node.id === "start")?.position).toEqual({ x: 80, y: 170 });
  });

  it("removes a node and all connected edges", () => {
    const workflow = createStarterFactoryWorkflow("6b89f55e-f57e-44d6-a7dd-7dfc29b3e1a1");
    const result = removeFactoryWorkflowNode(workflow.nodes, workflow.edges, "requirements");
    expect(result.nodes.some((node) => node.id === "requirements")).toBe(false);
    expect(result.edges).toHaveLength(1);
    expect(result.edges.every((edge) => edge.source !== "requirements" && edge.target !== "requirements")).toBe(true);
  });

  it("rejects self-connections and duplicate connections", () => {
    const edges = [{ id: "one", source: "start", target: "requirements" }];
    expect(connectFactoryWorkflowNodes(edges, "start", "start", "self")).toBeNull();
    expect(connectFactoryWorkflowNodes(edges, "start", "requirements", "duplicate")).toBeNull();
  });

  it("adds a new connection without mutating the original edge list", () => {
    const edges = [{ id: "one", source: "start", target: "requirements" }];
    const next = connectFactoryWorkflowNodes(edges, "requirements", "approval", "two");
    expect(next).toHaveLength(2);
    expect(edges).toHaveLength(1);
  });

  it("reports structural validation issues for an incomplete graph", () => {
    const workflow = createStarterFactoryWorkflow("6b89f55e-f57e-44d6-a7dd-7dfc29b3e1a1");
    workflow.edges = [];
    expect(validateFactoryWorkflow(workflow).length).toBeGreaterThan(0);
  });
});

describe("factory workflow auto layout", () => {
  it("places nodes in columns by their longest path and removes overlaps", () => {
    const workflow = createStarterFactoryWorkflow("6b89f55e-f57e-44d6-a7dd-7dfc29b3e1a1");
    const stacked = workflow.nodes.map((node) => ({ ...node, position: { x: 0, y: 0 } }));
    const size = { width: 244, height: 124 };
    expect(factoryWorkflowNodesOverlap(stacked, size)).toBe(true);

    const laid = layoutFactoryWorkflow(stacked, workflow.edges);
    expect(laid.map((node) => node.position.x)).toEqual([60, 480, 900, 1320]);
    expect(factoryWorkflowNodesOverlap(laid, size)).toBe(false);
  });

  it("stacks parallel branches in the same column", () => {
    const nodes = ["a", "b", "c", "d"].map((id) => createFactoryWorkflowNode("parallel", id, { x: 0, y: 0 }));
    const edges = [
      { id: "1", source: "a", target: "b" }, { id: "2", source: "a", target: "c" },
      { id: "3", source: "b", target: "d" }, { id: "4", source: "c", target: "d" },
    ];
    const laid = Object.fromEntries(layoutFactoryWorkflow(nodes, edges).map((node) => [node.id, node.position]));
    expect(laid.b!.x).toBe(laid.c!.x);
    expect(laid.b!.y).not.toBe(laid.c!.y);
    expect(laid.d!.x).toBeGreaterThan(laid.b!.x);
  });
});
