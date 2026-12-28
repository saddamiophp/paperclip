import { z } from "zod";
import type { CreateFactoryWorkflowInput, FactoryWorkflowEdge, FactoryWorkflowNode } from "./factory-workflows.js";
import type { FactoryIntakeAnswers } from "./factory-projects.js";

/**
 * Starter delivery workflows for a project. A project's workflow is created
 * from one of these (or from a company template) and then shaped in the
 * designer; `suggestFactoryWorkflowTemplate` picks one from the approved intake.
 */

type AgentRole = Extract<FactoryWorkflowNode, { type: "agent_task" }>["config"]["role"];
type ApproverRole = Extract<FactoryWorkflowNode, { type: "approval" }>["config"]["approverRole"];

type TemplateStep =
  | { kind: "agent"; id: string; role: AgentRole; instructions: string }
  | { kind: "approval"; id: string; role: ApproverRole; instructions: string }
  | { kind: "parallel"; id: string; branches: TemplateStep[][] };

export const FACTORY_WORKFLOW_TEMPLATE_IDS = ["web_app", "mobile_app", "api_service", "lean"] as const;
export type FactoryWorkflowTemplateId = (typeof FACTORY_WORKFLOW_TEMPLATE_IDS)[number];

export interface FactoryWorkflowTemplate {
  id: FactoryWorkflowTemplateId;
  name: string;
  description: string;
  steps: TemplateStep[];
}

const retry = { maxAttempts: 2, initialBackoffMs: 30_000 };

const BUILD_INSTRUCTIONS = "Follow the approved SLD. Commit small, reviewed changes and reference the REQ keys each change delivers.";

export const FACTORY_WORKFLOW_TEMPLATES: Record<FactoryWorkflowTemplateId, FactoryWorkflowTemplate> = {
  web_app: {
    id: "web_app",
    name: "Web application delivery",
    description: "Plan, build the API and web app in parallel, test, security review, release approval and deploy.",
    steps: [
      { kind: "agent", id: "plan", role: "architect", instructions: "Break the approved SRD and SLD into an implementation plan: milestones, tasks and the REQ keys each covers. Flag gaps before build starts." },
      { kind: "parallel", id: "build", branches: [
        [{ kind: "agent", id: "backend", role: "developer", instructions: `Build the backend, data model and API. ${BUILD_INSTRUCTIONS}` }],
        [{ kind: "agent", id: "frontend", role: "developer", instructions: `Build the web front end. ${BUILD_INSTRUCTIONS}` }],
      ] },
      { kind: "agent", id: "qa", role: "qa", instructions: "Write and run tests for every acceptance criterion in the requirements baseline. Report each REQ key as passed or failed with evidence." },
      { kind: "agent", id: "security", role: "security_reviewer", instructions: "Review authentication, authorization, data protection and dependencies against the SRD's security and compliance requirements." },
      { kind: "approval", id: "release", role: "product_owner", instructions: "Review the QA and security results and approve the release." },
      { kind: "agent", id: "deploy", role: "devops", instructions: "Deploy to production following the SLD's deployment design, verify health checks and report the release." },
    ],
  },
  mobile_app: {
    id: "mobile_app",
    name: "Mobile application delivery",
    description: "Plan, build the API, then the mobile app, test on devices, release approval and store submission.",
    steps: [
      { kind: "agent", id: "plan", role: "architect", instructions: "Break the approved SRD and SLD into an implementation plan for the API and mobile app, with the REQ keys each task covers." },
      { kind: "agent", id: "backend", role: "developer", instructions: `Build the backend and API the mobile app needs. ${BUILD_INSTRUCTIONS}` },
      { kind: "agent", id: "mobile", role: "developer", instructions: `Build the mobile app for the platforms in scope. ${BUILD_INSTRUCTIONS}` },
      { kind: "agent", id: "qa", role: "qa", instructions: "Test every acceptance criterion on the target devices and OS versions. Report each REQ key as passed or failed with evidence." },
      { kind: "approval", id: "release", role: "product_owner", instructions: "Review the QA results and approve the store release." },
      { kind: "agent", id: "deploy", role: "devops", instructions: "Release the API, build signed app bundles and prepare the store submissions." },
    ],
  },
  api_service: {
    id: "api_service",
    name: "API service delivery",
    description: "Design review, build, contract tests, security review, approval and deploy.",
    steps: [
      { kind: "agent", id: "plan", role: "architect", instructions: "Turn the SLD's API design into an implementation plan and versioned API contract, with the REQ keys each endpoint covers." },
      { kind: "agent", id: "build", role: "developer", instructions: `Build the service and its API. ${BUILD_INSTRUCTIONS}` },
      { kind: "agent", id: "qa", role: "qa", instructions: "Write contract and integration tests for every endpoint and acceptance criterion. Report each REQ key as passed or failed." },
      { kind: "agent", id: "security", role: "security_reviewer", instructions: "Review authentication, rate limiting, input validation and data protection." },
      { kind: "approval", id: "release", role: "engineering_lead", instructions: "Review the test and security results and approve the release." },
      { kind: "agent", id: "deploy", role: "devops", instructions: "Deploy the service, publish the API documentation and verify monitoring." },
    ],
  },
  lean: {
    id: "lean",
    name: "Lean build",
    description: "Build, test and approve: for small projects and prototypes.",
    steps: [
      { kind: "agent", id: "build", role: "developer", instructions: `Build the project. ${BUILD_INSTRUCTIONS}` },
      { kind: "agent", id: "qa", role: "qa", instructions: "Test every acceptance criterion and report each REQ key as passed or failed." },
      { kind: "approval", id: "release", role: "product_owner", instructions: "Review the result and approve it." },
    ],
  },
};

const COLUMN = 420;
const ROW = 200;

/** Builds a valid workflow definition from a template, laid out left to right. */
export function buildFactoryWorkflowFromTemplate(templateId: FactoryWorkflowTemplateId, name: string): CreateFactoryWorkflowInput {
  const template = FACTORY_WORKFLOW_TEMPLATES[templateId];
  const nodes: FactoryWorkflowNode[] = [{ id: "start", type: "trigger", position: { x: 60, y: ROW }, config: { triggerType: "manual" } }];
  const edges: FactoryWorkflowEdge[] = [];
  const connect = (source: string, target: string) => edges.push({ id: `${source}-to-${target}`, source, target });

  const place = (step: Exclude<TemplateStep, { kind: "parallel" }>, x: number, y: number) => {
    nodes.push(step.kind === "agent"
      ? { id: step.id, type: "agent_task", position: { x, y }, config: { role: step.role, instructions: step.instructions, retry } }
      : { id: step.id, type: "approval", position: { x, y }, config: { approverRole: step.role, instructions: step.instructions } });
  };

  let column = 1;
  let previous = ["start"];
  for (const step of template.steps) {
    const x = 60 + column * COLUMN;
    if (step.kind === "parallel") {
      nodes.push({ id: step.id, type: "parallel", position: { x, y: ROW }, config: {} });
      for (const source of previous) connect(source, step.id);
      const tails: string[] = [];
      let branchColumns = 0;
      step.branches.forEach((branch, index) => {
        const y = ROW + (index - (step.branches.length - 1) / 2) * ROW * 1.2;
        let tail = step.id;
        branch.forEach((branchStep, offset) => {
          if (branchStep.kind === "parallel") throw new Error("Nested parallel steps are not supported in templates");
          place(branchStep, x + (offset + 1) * COLUMN, y);
          connect(tail, branchStep.id);
          tail = branchStep.id;
        });
        tails.push(tail);
        branchColumns = Math.max(branchColumns, branch.length);
      });
      const joinId = `${step.id}-join`;
      nodes.push({ id: joinId, type: "join", position: { x: x + (branchColumns + 1) * COLUMN, y: ROW }, config: { joinPolicy: "all" } });
      for (const tail of tails) connect(tail, joinId);
      previous = [joinId];
      column += branchColumns + 2;
      continue;
    }
    place(step, x, ROW);
    for (const source of previous) connect(source, step.id);
    previous = [step.id];
    column += 1;
  }
  nodes.push({ id: "done", type: "end", position: { x: 60 + column * COLUMN, y: ROW }, config: { outcome: "completed" } });
  for (const source of previous) connect(source, "done");
  return { schemaVersion: 1, name, description: template.description, nodes, edges };
}

/** The template that best fits the project's approved intake. */
export function suggestFactoryWorkflowTemplate(answers: FactoryIntakeAnswers): FactoryWorkflowTemplateId {
  const platforms = Array.isArray(answers.platforms) ? answers.platforms : [];
  const budget = answers.budget_range;
  if (platforms.includes("mobile")) return "mobile_app";
  if (platforms.includes("web") || platforms.includes("desktop")) return budget === "under_25k" ? "lean" : "web_app";
  if (platforms.includes("api")) return "api_service";
  return "lean";
}

export const createFactoryProjectWorkflowSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  /** Start from a built-in template... */
  templateId: z.enum(FACTORY_WORKFLOW_TEMPLATE_IDS).optional(),
  /** ...or copy a company template workflow. */
  fromWorkflowId: z.string().uuid().optional(),
}).strict().refine((value) => !(value.templateId && value.fromWorkflowId), { message: "Choose a template or a workflow to copy, not both." });
export type CreateFactoryProjectWorkflowInput = z.infer<typeof createFactoryProjectWorkflowSchema>;
