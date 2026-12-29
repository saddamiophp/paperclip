import { useState } from "react";
import { CircleAlert, CircleCheck, CircleDashed, CircleX, ExternalLink, Loader2, Play, ShieldCheck, Workflow } from "lucide-react";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { FactoryDeliveryStep, FactoryDeliveryWorkflow, FactoryIdeaState } from "../../api/factory-projects";

function roleLabel(role: string | null) {
  return role ? role.replaceAll("_", " ") : "";
}

function designerHref(projectId: string, workflow: FactoryDeliveryWorkflow) {
  return `/factory/projects/${projectId}/workflows/${workflow.workflowId}`;
}

function DesignerLink({ projectId, workflow, children }: { projectId: string; workflow: FactoryDeliveryWorkflow; children: string }) {
  return (
    <Link to={designerHref(projectId, workflow)} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
      {children}
      <ExternalLink className="h-3 w-3" />
    </Link>
  );
}

/** Why the last run stopped, when it did not deliver. */
function lastRunProblem(workflow: FactoryDeliveryWorkflow) {
  const run = workflow.run;
  if (!run) return null;
  if (run.status === "cancelled") return "The last delivery run was cancelled.";
  if (run.status === "failed") return `The last delivery run failed${run.error ? `: ${run.error}` : "."}`;
  if (run.status === "completed" && run.outcome === "rejected") return "The last delivery run stopped: an approval was rejected.";
  if (run.status === "completed" && run.outcome === "failed") return "The last delivery run ended at a failure step.";
  return null;
}

/**
 * The manager's delivery workflow, before it runs: the board opens it in the
 * designer, edits it if needed, then starts delivery or asks for a redraft.
 */
export function DeliveryWorkflowReview({ projectId, workflow, busy, onStart, onRedraft }: {
  projectId: string;
  workflow: FactoryDeliveryWorkflow;
  busy: boolean;
  onStart: () => void;
  onRedraft: (feedback: string) => void;
}) {
  const [feedback, setFeedback] = useState("");
  const [redrafting, setRedrafting] = useState(false);
  const problem = lastRunProblem(workflow);
  const blocked = workflow.missingRoles.length > 0;
  return (
    <div className="space-y-3 rounded-xl border border-border px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <span className="flex items-center gap-1.5 text-sm font-medium"><Workflow className="h-4 w-4" />{workflow.name}</span>
          <p className="text-xs text-muted-foreground">
            The manager planned delivery as {workflow.agentSteps} agent steps (v{workflow.version}). Review it in the designer: change steps, agents or order, then start delivery.
          </p>
        </div>
        <DesignerLink projectId={projectId} workflow={workflow}>Open in designer</DesignerLink>
      </div>
      {problem ? (
        <p className="flex items-center gap-1.5 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
          <CircleAlert className="h-3.5 w-3.5 shrink-0" />{problem} Fix the workflow in the designer, then start delivery again.
        </p>
      ) : null}
      {blocked ? (
        <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          No agent can take the <strong>{workflow.missingRoles.map(roleLabel).join(", ")}</strong> steps. <Link to="/agents/new" className="text-primary hover:underline">Add an agent</Link>, or choose an agent for those steps in the designer.
        </p>
      ) : null}
      {redrafting ? (
        <div className="space-y-2">
          <Textarea
            value={feedback}
            onChange={(event) => setFeedback(event.target.value)}
            placeholder="What should the manager change? For example: deploy the API before the web app, add a load test."
            rows={3}
            aria-label="What to change in the delivery workflow"
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setRedrafting(false)}>Cancel</Button>
            <Button size="sm" disabled={busy || !feedback.trim()} onClick={() => onRedraft(feedback.trim())}>Ask for a new draft</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={() => setRedrafting(true)}>Redraft</Button>
          <Button disabled={busy || blocked} onClick={onStart}><Play className="h-4 w-4" />Start delivery</Button>
        </div>
      )}
    </div>
  );
}

function StepIcon({ status }: { status: string }) {
  if (status === "succeeded") return <CircleCheck className="h-4 w-4 shrink-0 text-primary" aria-label="Done" />;
  if (status === "failed") return <CircleX className="h-4 w-4 shrink-0 text-destructive" aria-label="Failed" />;
  if (status === "running" || status === "ready") return <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Running" />;
  if (status === "waiting_approval") return <ShieldCheck className="h-4 w-4 shrink-0 text-primary" aria-label="Waiting for approval" />;
  return <CircleDashed className="h-4 w-4 shrink-0 text-muted-foreground" aria-label={status === "skipped" ? "Skipped" : "Not started"} />;
}

function StepRow({ step, busy, onDecide }: {
  step: FactoryDeliveryStep;
  busy: boolean;
  onDecide: (approvalId: string, decision: "approve" | "reject", note: string) => void;
}) {
  const pendingApproval = step.approval?.status === "pending" ? step.approval : null;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-sm">
      <span className="flex min-w-0 items-center gap-2">
        <StepIcon status={step.status} />
        <span className="truncate">{step.title}</span>
        {step.role ? <span className="shrink-0 text-xs text-muted-foreground">{roleLabel(step.role)}</span> : null}
      </span>
      {pendingApproval ? (
        <span className="flex gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecide(pendingApproval.id, "reject", "Not ready yet.")}>Reject</Button>
          <Button size="sm" disabled={busy} onClick={() => onDecide(pendingApproval.id, "approve", "")}>Approve</Button>
        </span>
      ) : step.issue ? (
        <Link to={`/issues/${step.issue.identifier ?? step.issue.id}`} className="text-xs text-primary hover:underline">
          {step.issue.identifier ?? "Task"} · {step.issue.status.replace("_", " ")}
        </Link>
      ) : (
        <span className="text-xs text-muted-foreground">{step.status === "skipped" ? "skipped" : step.status === "pending" ? "waiting" : step.status.replace("_", " ")}</span>
      )}
    </li>
  );
}

/** A delivery run: each step with its task or approval, live. */
export function DeliveryRun({ projectId, state, busy, onDecide }: {
  projectId: string;
  state: FactoryIdeaState;
  busy: boolean;
  onDecide: (approvalId: string, decision: "approve" | "reject", note: string) => void;
}) {
  const workflow = state.deliveryWorkflow;
  const run = workflow?.run;
  if (!workflow || !run) return null;
  const done = run.steps.filter((step) => step.status === "succeeded" || step.status === "skipped").length;
  return (
    <div className="rounded-xl border border-border px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">{done} of {run.steps.length} steps done</span>
        <span className="flex gap-3">
          {state.delivery ? <Link to={`/issues/${state.delivery.identifier ?? state.delivery.issueId}`} className="text-xs text-primary hover:underline">Open the delivery issue</Link> : null}
          <DesignerLink projectId={projectId} workflow={workflow}>Watch in designer</DesignerLink>
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className="h-full bg-primary" style={{ width: `${run.steps.length ? Math.round((done / run.steps.length) * 100) : 0}%` }} />
      </div>
      <ul className="mt-2 divide-y divide-border">
        {run.steps.map((step) => <StepRow key={step.nodeId} step={step} busy={busy} onDecide={onDecide} />)}
      </ul>
    </div>
  );
}
