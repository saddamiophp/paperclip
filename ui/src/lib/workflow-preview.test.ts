import { describe, expect, it } from "vitest";
import type { FactoryWorkflowDefinition } from "@paperclipai/shared";
import { createStarterFactoryWorkflow } from "./workflow-editor";
import { previewRunNodes, startPreview, stepPreview, type PreviewStatuses } from "./workflow-preview";

function playToEnd(workflow: FactoryWorkflowDefinition): PreviewStatuses[] {
  const frames: PreviewStatuses[] = [startPreview(workflow)];
  for (let tick = 0; tick < 100; tick += 1) {
    const next = stepPreview(workflow, frames.at(-1)!);
    if (!next) return frames;
    frames.push(next);
  }
  throw new Error("preview did not finish");
}

describe("workflow preview", () => {
  it("walks the starter workflow to an end and resolves every step", () => {
    const workflow = createStarterFactoryWorkflow("wf-preview");
    const frames = playToEnd(workflow);
    const last = frames.at(-1)!;
    for (const node of workflow.nodes) {
      expect(["succeeded", "skipped"]).toContain(last[node.id]);
    }
    expect(workflow.nodes.some((node) => node.type === "end" && last[node.id] === "succeeded")).toBe(true);
  });

  it("lights each agent step up before handing off to the next", () => {
    const workflow = createStarterFactoryWorkflow("wf-preview");
    const frames = playToEnd(workflow);
    const agents = workflow.nodes.filter((node) => node.type === "agent_task");
    const firstRunning = agents.map((node) => frames.findIndex((frame) => frame[node.id] === "running"));
    expect(firstRunning.every((index) => index > 0)).toBe(true);
  });

  it("skips the branch a condition does not take", () => {
    const workflow: FactoryWorkflowDefinition = {
      ...createStarterFactoryWorkflow("wf-branch"),
      nodes: [
        { id: "t", type: "trigger", position: { x: 0, y: 0 }, config: { triggerType: "manual" } },
        { id: "c", type: "condition", position: { x: 1, y: 0 }, config: { field: "ok", operator: "is_not_empty" } },
        { id: "yes", type: "end", position: { x: 2, y: 0 }, config: { outcome: "completed" } },
        { id: "no", type: "end", position: { x: 2, y: 1 }, config: { outcome: "failed" } },
      ],
      edges: [
        { id: "e1", source: "t", target: "c" },
        { id: "e2", source: "c", target: "yes", label: "yes" },
        { id: "e3", source: "c", target: "no", label: "no" },
      ],
    } as FactoryWorkflowDefinition;
    const last = playToEnd(workflow).at(-1)!;
    expect(last.yes).toBe("succeeded");
    expect(last.no).toBe("skipped");
  });

  it("shapes agent steps with a working agent while they run", () => {
    const workflow = createStarterFactoryWorkflow("wf-preview");
    const agent = workflow.nodes.find((node) => node.type === "agent_task")!;
    const nodes = previewRunNodes(workflow, { [agent.id]: "running" }, {});
    expect(nodes[agent.id]?.work?.run?.status).toBe("running");
    expect(nodes[agent.id]?.work?.agent?.name).toBeTruthy();
  });
});
