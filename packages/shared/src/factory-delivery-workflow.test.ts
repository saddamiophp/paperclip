import { describe, expect, it } from "vitest";
import { parseFactoryDeliveryWorkflow, pickFactoryWorkflowAgent } from "./factory-delivery-workflow.js";

function doc(value: unknown) {
  return "The plan.\n```json\n" + JSON.stringify(value) + "\n```";
}

const parallelPlan = {
  name: "Delivery",
  nodes: [
    { id: "start", type: "trigger" },
    { id: "split", type: "parallel" },
    { id: "api", type: "agent_task", title: "dropped", config: { role: "developer", instructions: "Build the API", retry: { maxAttempts: 9 } } },
    { id: "web", type: "agent_task", config: { role: "developer", instructions: "Build the web app" } },
    { id: "merge", type: "join" },
    { id: "done", type: "end" },
  ],
  edges: [
    { source: "start", target: "split" },
    { source: "split", target: "api" },
    { source: "split", target: "web" },
    { from: "api", to: "merge" },
    { from: "web", to: "merge" },
    { source: "merge", target: "done" },
  ],
};

describe("parseFactoryDeliveryWorkflow", () => {
  it("fills in positions, retries and defaults, and lays parallel steps side by side", () => {
    const { workflow, errors } = parseFactoryDeliveryWorkflow(doc(parallelPlan), "Fallback");
    expect(errors).toEqual([]);
    const nodes = new Map(workflow!.nodes.map((node) => [node.id, node]));
    expect(nodes.get("api")).toMatchObject({ config: { role: "developer", retry: { maxAttempts: 5 } } });
    expect(nodes.get("api")).not.toHaveProperty("title");
    expect(nodes.get("merge")).toMatchObject({ config: { joinPolicy: "all" } });
    expect(nodes.get("done")).toMatchObject({ config: { outcome: "completed" } });
    expect(nodes.get("api")!.position.x).toBe(nodes.get("web")!.position.x);
    expect(nodes.get("api")!.position.y).not.toBe(nodes.get("web")!.position.y);
    expect(nodes.get("merge")!.position.x).toBeGreaterThan(nodes.get("api")!.position.x);
    expect(workflow!.edges.map((edge) => edge.id)).toEqual(["e1", "e2", "e3", "e4", "e5", "e6"]);
  });

  it("rejects a document without JSON, unknown roles and graphs that cannot run", () => {
    expect(parseFactoryDeliveryWorkflow("Just prose.", "X").errors[0]).toContain("no JSON block");
    expect(parseFactoryDeliveryWorkflow(doc({ nodes: [{ id: "a", type: "agent_task", config: { role: "wizard", instructions: "x" } }] }), "X").errors[0]).toContain("role must be one of");
    const noEnd = parseFactoryDeliveryWorkflow(doc({ nodes: [{ id: "start", type: "trigger" }, { id: "a", type: "agent_task", config: { role: "qa", instructions: "Test" } }], edges: [{ source: "start", target: "a" }] }), "X");
    expect(noEnd.workflow).toBeNull();
    expect(noEnd.errors.length).toBeGreaterThan(0);
  });
});

describe("pickFactoryWorkflowAgent", () => {
  it("takes the first preferred role that has an agent", () => {
    const team = [{ id: "e", role: "engineer" }, { id: "c", role: "cto" }];
    expect(pickFactoryWorkflowAgent("architect", team)?.id).toBe("c");
    expect(pickFactoryWorkflowAgent("devops", team)?.id).toBe("e");
    expect(pickFactoryWorkflowAgent("product_manager", team)).toBeNull();
  });
});
