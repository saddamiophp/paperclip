import type { FactoryWorkflowNode } from "@paperclipai/shared";
import { Check, GitBranch, GitMerge, Play, ShieldCheck, Sparkles } from "lucide-react";
import type { FactoryWorkflowNodeType } from "../../lib/workflow-editor";

export const NODE_LIBRARY: Array<{ type: FactoryWorkflowNodeType; label: string; description: string }> = [
  { type: "trigger", label: "Trigger", description: "Start a workflow" },
  { type: "agent_task", label: "Agent task", description: "Delegate work to an agent" },
  { type: "approval", label: "Human approval", description: "Wait for a decision" },
  { type: "condition", label: "Condition", description: "Branch on a result" },
  { type: "parallel", label: "Parallel", description: "Run branches together" },
  { type: "join", label: "Join", description: "Wait for branches" },
  { type: "end", label: "End", description: "Finish with an outcome" },
];

export const NODE_TITLES: Record<FactoryWorkflowNodeType, string> = {
  trigger: "Trigger",
  agent_task: "Agent task",
  approval: "Human approval",
  condition: "Condition",
  parallel: "Parallel",
  join: "Join",
  end: "End",
};

export const NODE_COLORS: Record<FactoryWorkflowNodeType, string> = {
  trigger: "border-sky-500/50 bg-sky-500/10",
  agent_task: "border-violet-500/50 bg-violet-500/10",
  approval: "border-amber-500/50 bg-amber-500/10",
  condition: "border-cyan-500/50 bg-cyan-500/10",
  parallel: "border-indigo-500/50 bg-indigo-500/10",
  join: "border-indigo-500/50 bg-indigo-500/10",
  end: "border-emerald-500/50 bg-emerald-500/10",
};

/** Icon colour of each step type, for the canvas tiles. */
export const NODE_ICON_COLORS: Record<FactoryWorkflowNodeType, string> = {
  trigger: "text-sky-500",
  agent_task: "text-violet-500",
  approval: "text-amber-500",
  condition: "text-cyan-500",
  parallel: "text-indigo-500",
  join: "text-indigo-500",
  end: "text-emerald-500",
};

/** Groups for the slide-in nodes panel. */
export const NODE_CATEGORIES: Array<{ id: string; label: string; types: FactoryWorkflowNodeType[] }> = [
  { id: "triggers", label: "Triggers", types: ["trigger"] },
  { id: "agents", label: "AI agents", types: ["agent_task"] },
  { id: "human", label: "Human in the loop", types: ["approval"] },
  { id: "flow", label: "Flow", types: ["condition", "parallel", "join", "end"] },
];

/** Drag payload type for dropping a library item onto the canvas. */
export const NODE_DRAG_MIME = "application/x-paperclip-factory-node";

export function NodeIcon({ type, className }: { type: FactoryWorkflowNodeType; className?: string }) {
  switch (type) {
    case "approval": return <ShieldCheck className={className} />;
    case "condition": return <GitBranch className={className} />;
    case "parallel":
    case "join": return <GitMerge className={className} />;
    case "end": return <Check className={className} />;
    case "trigger": return <Play className={className} />;
    case "agent_task": return <Sparkles className={className} />;
  }
}

export function nodeHeading(node: FactoryWorkflowNode): string {
  return node.type === "agent_task" ? node.config.role.replaceAll("_", " ") : NODE_TITLES[node.type];
}

export function nodeSubtitle(node: FactoryWorkflowNode): string {
  switch (node.type) {
    case "trigger": return node.config.triggerType.replaceAll("_", " ");
    case "agent_task": return node.config.instructions.split("\n")[0] ?? "";
    case "approval": return node.config.approverRole.replaceAll("_", " ");
    case "condition": return `${node.config.field} ${node.config.operator.replaceAll("_", " ")}${node.config.value == null ? "" : ` ${String(node.config.value)}`}`;
    case "parallel": return "Fan out branches";
    case "join": return `Wait for ${node.config.joinPolicy} branches`;
    case "end": return node.config.outcome;
  }
}
