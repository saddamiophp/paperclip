import { useCallback, useEffect, useState } from "react";
import { Check, CircleAlert, CircleCheck, CircleX, ExternalLink, GraduationCap, Loader2, Rocket, Sparkles, UserPlus, Wallet } from "lucide-react";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { FactoryIdeaStage, FactoryReleaseReadiness } from "@paperclipai/shared";
import { approvalsApi } from "../../api/approvals";
import { budgetsApi } from "../../api/budgets";
import { costsApi } from "../../api/costs";
import { factoryProjectsApi, type FactoryGenerationJob, type FactoryIdeaState } from "../../api/factory-projects";
import { cn, formatCents, projectUrl } from "../../lib/utils";
import { MarkdownBody } from "../MarkdownBody";
import { DeliveryRun, DeliveryWorkflowReview } from "./FactoryDeliveryWorkflow";
import { FactorySrdVersions } from "./FactorySrdVersions";
import { FactoryWorkspaceSetup } from "./FactoryWorkspaceSetup";

const POLL_MS = 5_000;
/** Stages where an agent or an approval is moving the project, so the page refreshes itself. */
const LIVE_STAGES: ReadonlySet<FactoryIdeaStage> = new Set(["questions_drafting", "srd_drafting", "srd_in_approval", "handing_over", "workflow_drafting", "building"]);

const STEPS = [
  { label: "Idea", hint: "Describe it" },
  { label: "Questions", hint: "Answer a few" },
  { label: "SRD", hint: "Review and approve" },
  { label: "Delivery", hint: "Agents build and deploy" },
] as const;

function stepIndex(stage: FactoryIdeaStage): number {
  if (stage === "idea" || stage === "questions_drafting") return 0;
  if (stage === "answering" || stage === "srd_drafting") return 1;
  if (stage === "srd_review" || stage === "srd_in_approval") return 2;
  return 3;
}

function errorText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function taskHref(job: FactoryGenerationJob | null) {
  return job?.issueId ? `/issues/${job.issueIdentifier ?? job.issueId}` : null;
}

function TaskLink({ job, children }: { job: FactoryGenerationJob | null; children: string }) {
  const href = taskHref(job);
  if (!href) return null;
  return (
    <Link to={href} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
      {children}
      <ExternalLink className="h-3 w-3" />
    </Link>
  );
}

function Working({ text, job }: { text: string; job: FactoryGenerationJob | null }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground" role="status">
      <Loader2 className="h-4 w-4 animate-spin" />
      <span>{text}</span>
      <TaskLink job={job}>Watch the task</TaskLink>
    </div>
  );
}

function FailedJob({ job, what }: { job: FactoryGenerationJob | null; what: string }) {
  if (!job || (job.status !== "failed" && job.status !== "cancelled")) return null;
  return (
    <p className="flex flex-wrap items-center gap-1.5 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
      <CircleAlert className="h-3.5 w-3.5 shrink-0" />
      <span>The last {what} {job.status === "cancelled" ? "was cancelled" : "failed"}: {job.error ?? "no reason given"}.</span>
      {taskHref(job) ? <Link to={taskHref(job)!} className="underline">Open the task</Link> : null}
    </p>
  );
}

function Warnings({ job }: { job: FactoryGenerationJob | null }) {
  if (!job || job.status !== "imported" || job.warnings.length === 0) return null;
  return (
    <ul className="list-disc space-y-0.5 rounded-lg border border-border bg-muted/30 py-2 pl-7 pr-3 text-xs text-muted-foreground">
      {job.warnings.map((warning) => <li key={warning}>{warning}</li>)}
    </ul>
  );
}

function MissingAgent({ role, purpose }: { role: string; purpose: string }) {
  return (
    <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
      Add an agent with the <strong>{role}</strong> role to {purpose}. <Link to="/agents/new" className="text-primary hover:underline">Add an agent</Link>
    </p>
  );
}

function Stepper({ current }: { current: number }) {
  return (
    <ol className="factory-pipeline grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Idea to delivery">
      {STEPS.map((step, index) => {
        const state = index < current ? "done" : index === current ? "current" : "upcoming";
        return (
          <li key={step.label}>
            <div
              data-state={state}
              aria-current={index === current ? "step" : undefined}
              className={cn(
                "factory-pipeline-step flex items-center gap-2.5 rounded-xl border px-3 py-2.5",
                index === current ? "border-primary bg-primary/5" : "border-border bg-card",
              )}
            >
              <span className="factory-pipeline-dot flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold">
                {state === "done" ? <Check className="h-3.5 w-3.5" /> : index + 1}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-xs font-semibold">{step.label}</span>
                <span className="block truncate text-(length:--text-micro) text-muted-foreground">{step.hint}</span>
              </span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function IdeaForm({ state, busy, onStart }: { state: FactoryIdeaState; busy: boolean; onStart: (idea: string) => void }) {
  const [idea, setIdea] = useState(state.idea ?? "");
  const tooShort = idea.trim().length < 20;
  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-sm font-semibold">What do you want to build?</h2>
        <p className="text-xs text-muted-foreground">
          Describe it in your own words. {state.agents.drafter ? `${state.agents.drafter.name} asks only what it cannot safely assume, then writes the SRD.` : "An architect agent asks only what it cannot safely assume, then writes the SRD."}
        </p>
      </div>
      <Textarea
        value={idea}
        onChange={(event) => setIdea(event.target.value)}
        rows={5}
        placeholder="For example: a portal where our clients see their invoices and pay them online by card, with a dashboard for our finance team."
        aria-label="Your idea"
      />
      <FailedJob job={state.jobs.questions} what="questions draft" />
      {!state.agents.drafter ? <MissingAgent role="CTO or PM" purpose="ask the questions and write the SRD" /> : null}
      <div className="flex justify-end">
        <Button onClick={() => onStart(idea.trim())} disabled={busy || tooShort || !state.agents.drafter}>
          <Sparkles className="mr-1.5 h-4 w-4" />
          {state.idea ? "Ask new questions" : "Start"}
        </Button>
      </div>
    </div>
  );
}

function QuestionsForm({ state, busy, onSubmit, onEditIdea }: {
  state: FactoryIdeaState;
  busy: boolean;
  onSubmit: (answers: Record<string, string>) => void;
  onEditIdea: () => void;
}) {
  const questions = state.questions ?? [];
  const [answers, setAnswers] = useState<Record<string, string>>(state.answers);
  const setAnswer = (id: string, value: string) => setAnswers((current) => ({ ...current, [id]: value }));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{questions.length > 0 ? `${questions.length} questions before the SRD` : "No questions needed"}</h2>
          <p className="text-xs text-muted-foreground">
            {questions.length > 0 ? "Answer what you can. A blank answer uses the assumption shown." : "The idea is clear enough to write the SRD."}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onEditIdea} disabled={busy}>Change the idea</Button>
      </div>
      <blockquote className="border-l-2 border-border pl-3 text-xs text-muted-foreground">{state.idea}</blockquote>
      <Warnings job={state.jobs.questions} />
      <ol className="space-y-4">
        {questions.map((question, index) => (
          <li key={question.id} className="space-y-1.5">
            <label htmlFor={`idea-${question.id}`} className="block text-sm font-medium">{index + 1}. {question.question}</label>
            {question.why ? <p className="text-xs text-muted-foreground">{question.why}</p> : null}
            {question.options.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {question.options.map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setAnswer(question.id, option)}
                    aria-pressed={answers[question.id] === option}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 text-xs",
                      answers[question.id] === option ? "border-primary bg-primary/10 text-primary" : "border-border hover:border-primary/40",
                    )}
                  >
                    {option}
                  </button>
                ))}
              </div>
            ) : null}
            <Textarea
              id={`idea-${question.id}`}
              value={answers[question.id] ?? ""}
              onChange={(event) => setAnswer(question.id, event.target.value)}
              rows={2}
              placeholder={question.assumption ? `Leave blank to assume: ${question.assumption}` : "Your answer"}
            />
          </li>
        ))}
      </ol>
      <FailedJob job={state.jobs.srd} what="SRD draft" />
      <div className="flex justify-end">
        <Button onClick={() => onSubmit(answers)} disabled={busy || !state.agents.drafter}>
          <Sparkles className="mr-1.5 h-4 w-4" />
          Write the SRD
        </Button>
      </div>
    </div>
  );
}

function SrdDocument({ state, open }: { state: FactoryIdeaState; open: boolean }) {
  return (
    <details open={open} className="group rounded-xl border border-border">
      <summary className="cursor-pointer select-none px-4 py-2.5 text-sm font-medium">
        Software Requirements Document v{state.srd.version}
        <span className="ml-2 text-xs font-normal text-muted-foreground">{state.requirements.length} requirements</span>
      </summary>
      <div className="space-y-4 border-t border-border px-4 py-3">
        <MarkdownBody>{state.srd.body}</MarkdownBody>
        {state.requirements.length > 0 ? (
          <div>
            <h3 className="mb-1.5 text-xs font-semibold uppercase text-muted-foreground">Requirements</h3>
            <ul className="space-y-1 text-xs">
              {state.requirements.map((requirement) => (
                <li key={requirement.key} className="flex gap-2">
                  <span className="shrink-0 font-mono text-muted-foreground">{requirement.key}</span>
                  <span className="shrink-0 text-muted-foreground">[{requirement.priority}]</span>
                  <span>{requirement.title}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </details>
  );
}

function SrdReview({ companyId, projectId, state, busy, onApprove, onRevise, onState }: {
  companyId: string;
  projectId: string;
  onState: (next: FactoryIdeaState) => void;
  state: FactoryIdeaState;
  busy: boolean;
  onApprove: () => void;
  onRevise: (feedback: string) => void;
}) {
  const [feedback, setFeedback] = useState("");
  const inApproval = state.stage === "srd_in_approval";
  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-sm font-semibold">{inApproval ? "The SRD is waiting for approval" : "Review the SRD"}</h2>
        <p className="text-xs text-muted-foreground">
          This is the only document you approve. On approval, {state.agents.manager?.name ?? "the Workflow Automation Manager"} plans the work and runs it with the team's agents.
        </p>
      </div>
      {state.srd.reviewNote ? <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">Reviewer note: {state.srd.reviewNote}</p> : null}
      <Warnings job={state.jobs.srd} />
      <FailedJob job={state.jobs.srd} what="SRD revision" />
      <FactoryWorkspaceSetup companyId={companyId} projectId={projectId} state={state} onSaved={onState} />
      <FactorySrdVersions companyId={companyId} projectId={projectId} srdVersion={state.srd.version} />
      <SrdDocument state={state} open />
      {inApproval ? null : (
        <div className="space-y-1.5">
          <label htmlFor="idea-srd-feedback" className="block text-xs font-medium">What should change? (optional)</label>
          <Textarea
            id="idea-srd-feedback"
            value={feedback}
            onChange={(event) => setFeedback(event.target.value)}
            rows={2}
            placeholder="For example: payments are out of scope for the first release, and admins sign in with Google."
          />
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {inApproval ? null : (
          <Button variant="outline" onClick={() => onRevise(feedback.trim())} disabled={busy || feedback.trim().length < 3}>
            Request changes
          </Button>
        )}
        <Button onClick={onApprove} disabled={busy || (!inApproval && feedback.trim().length > 0)}>
          <Check className="mr-1.5 h-4 w-4" />
          Approve and hand over
        </Button>
      </div>
    </div>
  );
}

/** A board decision the manager asked for on its delivery task, such as the production release. */
function ReleaseDecision({ companyId, projectId, approval, busy, onDecide }: {
  companyId: string;
  projectId: string;
  approval: NonNullable<FactoryIdeaState["releaseApproval"]>;
  busy: boolean;
  onDecide: (decision: "approve" | "reject", note: string) => void;
}) {
  const [note, setNote] = useState("");
  const [readiness, setReadiness] = useState<FactoryReleaseReadiness | null>(null);
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const pending = approval.status === "pending";

  // The live checks are the evidence for the decision: test coverage and results, and security.
  useEffect(() => {
    if (!pending) return;
    let cancelled = false;
    factoryProjectsApi.release(companyId, projectId)
      .then((release) => { if (!cancelled) setReadiness(release.readiness); })
      .catch((error) => { if (!cancelled) setReadinessError(errorText(error, "The release checks could not be loaded.")); });
    return () => { cancelled = true; };
  }, [companyId, projectId, pending, approval.id]);
  const required = readiness?.checks.filter((check) => check.level === "required") ?? [];
  return (
    <div className={cn("space-y-2 rounded-xl border px-4 py-3", pending ? "border-primary bg-primary/5" : "border-border")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">{approval.title ?? "The manager is asking for a decision"}</span>
        <span className="text-xs text-muted-foreground">{pending ? "Waiting for you" : approval.status.replace("_", " ")}</span>
      </div>
      {approval.summary ? <MarkdownBody>{approval.summary}</MarkdownBody> : null}
      {pending && readiness ? (
        <div className="space-y-1">
          <p className="text-xs font-medium">{readiness.ready ? "Every required check passes." : "Some required checks are not passing yet."}</p>
          <ul className="space-y-0.5 text-xs">
            {required.map((check) => (
              <li key={check.key} className="flex items-start gap-1.5">
                {check.passed
                  ? <CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-(--status-task-done)" />
                  : <CircleX className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />}
                <span>{check.label} <span className="text-muted-foreground">· {check.detail}</span></span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {pending && readinessError ? <p className="text-xs text-destructive" role="alert">{readinessError}</p> : null}
      {!pending && approval.decisionNote ? <p className="text-xs text-muted-foreground">Decision note: {approval.decisionNote}</p> : null}
      {pending ? (
        <>
          <Textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} placeholder="Note for the manager (required to reject)" aria-label="Decision note" />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => onDecide("reject", note.trim())} disabled={busy || note.trim().length < 3}>Reject</Button>
            <Button onClick={() => onDecide("approve", note.trim())} disabled={busy}><Check className="mr-1.5 h-4 w-4" />Approve release</Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** The project's spend from Paperclip's cost ledger, against its project budget if one is set. */
function ProjectSpend({ companyId, projectId, projectName }: { companyId: string; projectId: string; projectName: string }) {
  const [spend, setSpend] = useState<{ costCents: number; budget: { amount: number; observedAmount: number; status: string } | null } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    Promise.all([costsApi.byProject(companyId), budgetsApi.overview(companyId)])
      .then(([costs, overview]) => {
        if (cancelled) return;
        const row = costs.find((item) => item.projectId === projectId);
        const policy = overview.policies.find((item) => item.scopeType === "project" && item.scopeId === projectId && item.isActive);
        setSpend({
          costCents: row?.costCents ?? 0,
          budget: policy ? { amount: policy.amount, observedAmount: policy.observedAmount, status: policy.status } : null,
        });
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [companyId, projectId]);
  const budgetHref = `${projectUrl({ id: projectId, name: projectName })}/budget`;
  if (failed) return <p className="text-xs text-destructive" role="alert">The project's spend could not be loaded.</p>;
  if (!spend) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <Wallet className="h-3.5 w-3.5" />
      <span>Agent spend on this project: {formatCents(spend.costCents)}</span>
      {spend.budget ? (
        <span className={cn(spend.budget.status === "hard_stop" && "text-destructive", spend.budget.status === "warning" && "text-(--status-task-blocked)")}>
          · this month {formatCents(spend.budget.observedAmount)} of {formatCents(spend.budget.amount)} budget
        </span>
      ) : <span>· no project budget</span>}
      <Link to={budgetHref} className="text-primary hover:underline">{spend.budget ? "Change budget" : "Set a budget"}</Link>
    </div>
  );
}

/** Roles the manager asked to hire: Paperclip hire approvals linked to its delivery task. */
function HireRequests({ requests, busy, onDecide }: {
  requests: FactoryIdeaState["hireRequests"];
  busy: boolean;
  onDecide: (approvalId: string, decision: "approve" | "reject", note: string) => void;
}) {
  if (requests.length === 0) return null;
  return (
    <div className="space-y-2 rounded-xl border border-border px-4 py-3">
      <div>
        <span className="flex items-center gap-1.5 text-sm font-medium"><UserPlus className="h-4 w-4" />Team requests</span>
        <p className="text-xs text-muted-foreground">The manager needs these roles for this project. An approved hire joins the team with the manager's runtime.</p>
      </div>
      <ul className="space-y-1.5">
        {requests.map((request) => (
          <li key={request.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>{request.name ?? "New agent"}{request.role ? <span className="text-muted-foreground"> · {request.role}</span> : null}</span>
            {request.status === "pending" ? (
              <span className="flex gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecide(request.id, "reject", "Not needed for this project.")}>Decline</Button>
                <Button size="sm" disabled={busy} onClick={() => onDecide(request.id, "approve", "")}>Approve hire</Button>
              </span>
            ) : <span className="text-xs text-muted-foreground">{request.status.replace("_", " ")}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** After delivery: the manager's retrospective and the skill changes it proposes. */
function Lessons({ state, busy, onRestart, onDecide }: {
  state: FactoryIdeaState;
  busy: boolean;
  onRestart: () => void;
  onDecide: (approvalId: string, decision: "approve" | "reject", note: string) => void;
}) {
  const [note, setNote] = useState("");
  const job = state.jobs.retrospective;
  const learning = state.learning;
  if (state.stage !== "delivered") return null;
  const approval = learning?.approval ?? null;
  const pending = approval?.status === "pending";
  const failed = job?.status === "failed" || job?.status === "cancelled";
  return (
    <div className={cn("space-y-2 rounded-xl border px-4 py-3", pending ? "border-primary bg-primary/5" : "border-border")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-medium"><GraduationCap className="h-4 w-4" />Lessons learned</span>
        <TaskLink job={job}>Open the task</TaskLink>
      </div>
      {!job && !state.agents.manager ? <MissingAgent role="PM" purpose="write the retrospective" /> : null}
      {!job && state.agents.manager ? <Working text="Starting the retrospective…" job={null} /> : null}
      {job?.status === "running" && !learning?.body ? <Working text={`${job.agentName ?? "The manager"} is reviewing the delivery…`} job={job} /> : null}
      <FailedJob job={failed ? job : null} what="retrospective" />
      {failed ? <div className="flex justify-end"><Button size="sm" onClick={onRestart} disabled={busy || !state.agents.manager}>Ask again</Button></div> : null}
      {learning?.body ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-xs text-muted-foreground">Read the retrospective</summary>
          <div className="mt-2"><MarkdownBody>{learning.body}</MarkdownBody></div>
        </details>
      ) : null}
      {learning && learning.proposals.length > 0 ? (
        <ol className="list-decimal space-y-1.5 pl-5 text-sm">
          {learning.proposals.map((proposal, index) => (
            <li key={index}>
              <span className="font-medium">{proposal.title}</span>
              <span className="text-muted-foreground"> · {proposal.skill ? `skill ${proposal.skill}` : "new skill"}</span>
              <p className="text-xs">{proposal.change}</p>
              {proposal.reason ? <p className="text-xs text-muted-foreground">Why: {proposal.reason}</p> : null}
            </li>
          ))}
        </ol>
      ) : null}
      {job?.status === "imported" && learning && learning.proposals.length === 0 ? <p className="text-xs text-muted-foreground">No skill changes proposed.</p> : null}
      {approval && pending ? (
        <>
          <Textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} placeholder="Optional: which proposals to skip (required to reject)" aria-label="Decision note" />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => onDecide(approval.id, "reject", note.trim())} disabled={busy || note.trim().length < 3}>Reject</Button>
            <Button onClick={() => onDecide(approval.id, "approve", note.trim())} disabled={busy}><Check className="mr-1.5 h-4 w-4" />Approve changes</Button>
          </div>
        </>
      ) : null}
      {approval?.status === "approved" ? (
        <p className="text-xs text-muted-foreground">
          Approved. {job?.status === "imported" ? "The manager applied the changes" : "The manager is applying the changes"}; every skill keeps its earlier versions, so you can restore one in Skills.
        </p>
      ) : null}
      {approval && !pending && approval.status !== "approved" ? <p className="text-xs text-muted-foreground">{approval.status.replace("_", " ")}{approval.decisionNote ? `: ${approval.decisionNote}` : ""}</p> : null}
    </div>
  );
}

function deliveryHeading(state: FactoryIdeaState) {
  const manager = state.jobs.handover?.agentName ?? state.agents.manager?.name ?? "The manager";
  switch (state.stage) {
    case "delivered": return "Delivered";
    case "workflow_drafting": return `${manager} is planning delivery`;
    case "workflow_review": return "Review the delivery workflow";
    case "building": return state.deliveryWorkflow ? "Delivery is running" : `${manager} is delivering`;
    default: return "Handing over";
  }
}

function Delivery({ companyId, projectId, state, busy, onRestart, onStartDelivery, onRestartLessons, onDecide, onState }: {
  companyId: string;
  projectId: string;
  onState: (next: FactoryIdeaState) => void;
  state: FactoryIdeaState;
  busy: boolean;
  onRestart: (feedback?: string) => void;
  onStartDelivery: () => void;
  onRestartLessons: () => void;
  onDecide: (approvalId: string, decision: "approve" | "reject", note: string) => void;
}) {
  const handover = state.jobs.handover;
  const tasks = state.delivery?.tasks ?? {};
  const done = tasks.done ?? 0;
  const restartable = state.stage === "handing_over" && (handover?.status === "failed" || handover?.status === "cancelled");
  const workflowMode = Boolean(state.deliveryWorkflow) || handover?.kind === "delivery_workflow";
  return (
    <div className="space-y-3">
      <div>
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <Rocket className="h-4 w-4" />
          {deliveryHeading(state)}
        </h2>
        <p className="text-xs text-muted-foreground">
          SRD v{state.srd.approvedVersion} is approved with {state.baselineVersion > 0 ? `requirement baseline v${state.baselineVersion}` : "no requirement baseline"}.
        </p>
        <ProjectSpend companyId={companyId} projectId={projectId} projectName={state.project.name} />
      </div>
      <FactoryWorkspaceSetup companyId={companyId} projectId={projectId} state={state} onSaved={onState} />
      {state.stage === "handing_over" && !state.agents.manager ? <MissingAgent role="PM" purpose="act as the Workflow Automation Manager" /> : null}
      {state.stage === "handing_over" && state.agents.manager && state.workspace && !restartable ? <Working text={`Handing over to ${state.agents.manager.name}…`} job={handover} /> : null}
      {state.stage === "workflow_drafting" ? <Working text={`${handover?.agentName ?? "The manager"} is turning the SRD into a delivery workflow…`} job={handover} /> : null}
      <FailedJob job={restartable ? handover : null} what={workflowMode ? "delivery workflow draft" : "delivery task"} />
      {state.stage === "workflow_review" && state.deliveryWorkflow ? (
        <>
          <Warnings job={handover} />
          <DeliveryWorkflowReview
            key={`${state.deliveryWorkflow.workflowId}-${state.deliveryWorkflow.version}`}
            projectId={projectId}
            workflow={state.deliveryWorkflow}
            busy={busy}
            onStart={onStartDelivery}
            onRedraft={(feedback) => onRestart(feedback)}
          />
        </>
      ) : null}
      {state.stage === "building" || state.stage === "delivered" ? <DeliveryRun projectId={projectId} state={state} busy={busy} onDecide={onDecide} /> : null}
      {state.releaseApproval ? (
        <ReleaseDecision
          key={state.releaseApproval.id}
          companyId={companyId}
          projectId={projectId}
          approval={state.releaseApproval}
          busy={busy}
          onDecide={(decision, note) => onDecide(state.releaseApproval!.id, decision, note)}
        />
      ) : null}
      <HireRequests requests={state.hireRequests} busy={busy} onDecide={onDecide} />
      <Lessons state={state} busy={busy} onRestart={onRestartLessons} onDecide={onDecide} />
      {state.delivery && !workflowMode ? (
        <div className="rounded-xl border border-border px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm">
              {state.delivery.total > 0 ? `${done} of ${state.delivery.total} tasks done` : "Planning the tasks…"}
            </span>
            <TaskLink job={handover}>{state.stage === "delivered" ? "Read the delivery report" : "Open the delivery task"}</TaskLink>
          </div>
          {state.delivery.total > 0 ? (
            <>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                <div className="h-full bg-primary" style={{ width: `${Math.round((done / state.delivery.total) * 100)}%` }} />
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">
                {Object.entries(tasks).map(([status, value]) => `${value} ${status.replace("_", " ")}`).join(" · ")}
              </p>
            </>
          ) : null}
        </div>
      ) : null}
      {restartable ? (
        <div className="flex justify-end">
          <Button onClick={() => onRestart()} disabled={busy || !state.agents.manager}>{workflowMode ? "Draft the workflow again" : "Hand over again"}</Button>
        </div>
      ) : null}
      <SrdDocument state={state} open={false} />
      <FactorySrdVersions companyId={companyId} projectId={projectId} srdVersion={state.srd.version} />
    </div>
  );
}

/**
 * Idea to delivery: an idea, an agent's clarifying questions, one SRD
 * approval, then the Workflow Automation Manager runs delivery.
 */
export function FactoryIdeaFlow({ companyId, projectId, onProjectName }: { companyId: string; projectId: string; onProjectName?: (name: string) => void }) {
  const [state, setState] = useState<FactoryIdeaState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingIdea, setEditingIdea] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await factoryProjectsApi.idea(companyId, projectId));
    } catch (loadError) {
      setError(errorText(loadError, "Unable to load this project."));
    }
  }, [companyId, projectId]);

  useEffect(() => {
    setState(null);
    void load();
  }, [load]);

  const name = state?.project.name;
  useEffect(() => {
    if (name) onProjectName?.(name);
  }, [name, onProjectName]);

  // After delivery the page still follows the retrospective while it runs.
  const live = state ? LIVE_STAGES.has(state.stage) || (state.stage === "delivered" && (!state.jobs.retrospective || state.jobs.retrospective.status === "running")) : false;
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [live, load]);

  async function run(action: () => Promise<FactoryIdeaState | void>) {
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      if (next) setState(next);
      else await load();
      setEditingIdea(false);
    } catch (actionError) {
      setError(errorText(actionError, "That did not work. Try again."));
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (!state) {
    return error
      ? <p className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive" role="alert">{error}</p>
      : <p className="text-sm text-muted-foreground" role="status">Loading…</p>;
  }

  const stage: FactoryIdeaStage = editingIdea ? "idea" : state.stage;
  const drafter = state.jobs.questions?.agentName ?? state.agents.drafter?.name ?? "The architect";
  return (
    <div className="space-y-4">
      <Stepper current={stepIndex(stage)} />
      <section className="rounded-xl border border-border bg-card p-4">
        {stage === "idea" ? <IdeaForm state={state} busy={busy} onStart={(idea) => run(() => factoryProjectsApi.startIdea(companyId, projectId, { idea }))} /> : null}
        {stage === "questions_drafting" ? <Working text={`${drafter} is reading your idea and preparing questions…`} job={state.jobs.questions} /> : null}
        {stage === "answering" ? (
          <QuestionsForm
            key={state.jobs.questions?.id ?? "questions"}
            state={state}
            busy={busy}
            onEditIdea={() => setEditingIdea(true)}
            onSubmit={(answers) => run(() => factoryProjectsApi.answerIdea(companyId, projectId, { answers }))}
          />
        ) : null}
        {stage === "srd_drafting" ? <Working text={`${state.jobs.srd?.agentName ?? drafter} is writing the SRD…`} job={state.jobs.srd} /> : null}
        {stage === "srd_review" || stage === "srd_in_approval" ? (
          <SrdReview
            key={`srd-${state.srd.version}`}
            companyId={companyId}
            projectId={projectId}
            onState={setState}
            state={state}
            busy={busy}
            onRevise={(feedback) => run(() => factoryProjectsApi.reviseIdeaSrd(companyId, projectId, { feedback }))}
            onApprove={() => run(async () => {
              // The board approval is the governed decision; submitting only opens it.
              let approvalId = state.srd.status === "in_review" ? state.srd.approval?.id ?? null : null;
              if (!approvalId) {
                const documents = await factoryProjectsApi.submitDocument(companyId, projectId, "srd");
                approvalId = documents.find((document) => document.kind === "srd")?.approvalId ?? null;
              }
              if (!approvalId) throw new Error("The SRD was submitted, but its approval could not be found. Open Approvals to decide it.");
              await approvalsApi.approve(approvalId);
            })}
          />
        ) : null}
        {stage === "handing_over" || stage === "workflow_drafting" || stage === "workflow_review" || stage === "building" || stage === "delivered" ? (
          <Delivery
            companyId={companyId}
            projectId={projectId}
            state={state}
            busy={busy}
            onRestart={(feedback) => run(() => factoryProjectsApi.restartHandover(companyId, projectId, feedback))}
            onStartDelivery={() => run(() => factoryProjectsApi.startDelivery(companyId, projectId))}
            onRestartLessons={() => run(() => factoryProjectsApi.restartRetrospective(companyId, projectId))}
            onState={setState}
            onDecide={(approvalId, decision, note) => run(async () => {
              if (decision === "approve") await approvalsApi.approve(approvalId, note || undefined);
              else await approvalsApi.reject(approvalId, note);
            })}
          />
        ) : null}
        {error ? <p className="mt-3 text-xs text-destructive" role="alert">{error}</p> : null}
      </section>
    </div>
  );
}
