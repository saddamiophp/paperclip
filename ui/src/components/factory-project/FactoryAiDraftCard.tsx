import { useEffect, useState } from "react";
import { CircleAlert, CircleCheck, ExternalLink, Sparkles } from "lucide-react";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { FactoryGenerationJob } from "../../api/factory-projects";

const LAST_AGENT_KEY = "paperclip.factory.draftingAgent";

export interface FactoryDraftRequest {
  /** Absent when the server picks the agent by role. */
  agentId?: string;
  brief?: string;
  feedback?: string;
}

const fieldClass = "w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm text-foreground";

function jobResultText(job: FactoryGenerationJob): string {
  const result = job.result ?? {};
  if (job.kind === "intake_spec") {
    return `Imported ${Number(result.answerCount ?? 0)} intake answers and ${Number(result.requirementCount ?? 0)} requirements. Review them, then submit.`;
  }
  if (job.kind === "design_brief") {
    return `Imported design brief v${Number(result.version ?? 0)}. Review it, link the artifacts, then submit the design for approval.`;
  }
  if (job.kind === "security_review") {
    return `Reported ${Number(result.findingCount ?? 0)} findings. Triage them below.`;
  }
  if (job.kind === "decisions") {
    return `Imported ${Number(result.decisionCount ?? 0)} new decisions. Review them, then submit them for approval.`;
  }
  if (job.kind === "test_plan") {
    return `Imported ${Number(result.testCaseCount ?? 0)} test cases. You sign them off with the production release; submitting the plan on its own is optional.`;
  }
  const documents = Array.isArray(result.documents) ? (result.documents as string[]).map((kind) => kind.toUpperCase()).join(" and ") : "the documents";
  return `Imported ${documents}. Review and edit them, then submit each for approval.`;
}

/**
 * Starts an AI drafting task and shows its progress. The draft is written by
 * a Paperclip agent as a normal task (chosen here, or picked by role when no
 * agent list is given), so its run, cost and output are
 * visible on that task; the result lands here as a draft for people to review.
 */
export function FactoryAiDraftCard({
  title,
  description,
  agents,
  job,
  withBrief,
  initialBrief,
  hasDraft,
  disabledReason,
  onGenerate,
}: {
  title: string;
  description: string;
  /** Omit to let the server pick the agent by role; no choice is shown. */
  agents?: Array<{ id: string; name: string; status: string }>;
  job: FactoryGenerationJob | null;
  withBrief: boolean;
  initialBrief?: string | null;
  /** A draft exists already: offer reviewer feedback for the regeneration. */
  hasDraft: boolean;
  disabledReason?: string | null;
  onGenerate: (request: FactoryDraftRequest) => Promise<void>;
}) {
  const chooseAgent = agents !== undefined;
  const usableAgents = (agents ?? []).filter((agent) => agent.status !== "terminated" && agent.status !== "pending_approval");
  const [agentId, setAgentId] = useState(() => localStorage.getItem(LAST_AGENT_KEY) ?? "");
  const [brief, setBrief] = useState(initialBrief ?? "");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialBrief && !brief) setBrief(initialBrief);
  }, [initialBrief]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (chooseAgent && usableAgents.length > 0 && !usableAgents.some((agent) => agent.id === agentId)) setAgentId(usableAgents[0]!.id);
  }, [chooseAgent, usableAgents, agentId]);

  const running = job?.status === "running";
  const briefTooShort = withBrief && brief.trim().length < 20;
  const blocked = Boolean(disabledReason) || running || busy || (chooseAgent && !agentId) || briefTooShort;

  async function generate() {
    if (blocked) return;
    setBusy(true);
    setError(null);
    try {
      if (chooseAgent) localStorage.setItem(LAST_AGENT_KEY, agentId);
      await onGenerate({
        ...(chooseAgent ? { agentId } : {}),
        ...(withBrief ? { brief: brief.trim() } : {}),
        ...(hasDraft && feedback.trim() ? { feedback: feedback.trim() } : {}),
      });
      setFeedback("");
    } catch (generateError) {
      setError(generateError instanceof Error ? generateError.message : "Unable to start the draft.");
    } finally {
      setBusy(false);
    }
  }

  const taskLink = job?.issueId ? `/issues/${job.issueIdentifier ?? job.issueId}` : null;

  return (
    <section className="factory-ai-card space-y-3 rounded-xl border border-border bg-card p-4" data-running={running || undefined} aria-label={title}>
      <div className="flex items-start gap-3">
        <span className="factory-ai-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Sparkles className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{title}</h2>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      </div>

      {running ? (
        <div className="factory-reveal flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5 text-sm" role="status">
          <span className="factory-typing" aria-hidden><span /><span /><span /></span>
          <span className="min-w-0 flex-1">
            <strong>{job.agentName ?? "The agent"}</strong> is drafting. This page updates when the task is done.
          </span>
          {taskLink ? <Link to={taskLink} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">Watch the task {job.issueIdentifier ?? ""}<ExternalLink className="h-3 w-3" /></Link> : null}
        </div>
      ) : null}

      {job && !running ? (
        job.status === "imported" ? (
          <div className="factory-reveal space-y-1 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs">
            <p className="flex items-center gap-1.5 text-foreground"><CircleCheck className="h-3.5 w-3.5 text-(--status-task-done)" />{jobResultText(job)}</p>
            {job.warnings.length > 0 ? (
              <details>
                <summary className="cursor-pointer text-muted-foreground">{job.warnings.length} part{job.warnings.length === 1 ? "" : "s"} of the draft were skipped</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{job.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
              </details>
            ) : null}
            {taskLink ? <Link to={taskLink} className="inline-flex items-center gap-1 text-primary hover:underline">Open the drafting task<ExternalLink className="h-3 w-3" /></Link> : null}
          </div>
        ) : (
          <p className="factory-reveal flex items-start gap-1.5 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-xs text-destructive" role="alert">
            <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              The last draft {job.status === "cancelled" ? "was cancelled" : "failed"}: {job.error ?? "no result was imported."}{" "}
              {taskLink ? <Link to={taskLink} className="underline">Open the task</Link> : null}
            </span>
          </p>
        )
      ) : null}

      {withBrief ? (
        <label className="block space-y-1.5 text-xs text-muted-foreground">
          Project brief
          <Textarea
            rows={5}
            value={brief}
            maxLength={20000}
            disabled={running}
            onChange={(event) => setBrief(event.target.value)}
            placeholder="Paste the client's brief, meeting notes or email: who it is for, what it must do, platforms, integrations, deadlines, budget, constraints…"
          />
        </label>
      ) : null}

      {hasDraft ? (
        <label className="block space-y-1.5 text-xs text-muted-foreground">
          What should change? <span className="text-muted-foreground/70">(optional, sent with the regeneration)</span>
          <Textarea rows={2} value={feedback} maxLength={5000} disabled={running} onChange={(event) => setFeedback(event.target.value)} placeholder="For example: split payments into a separate requirement, and assume SSO only." />
        </label>
      ) : null}

      <div className="flex flex-wrap items-end justify-between gap-3">
        {chooseAgent ? (
          <label className="block min-w-56 flex-1 space-y-1.5 text-xs text-muted-foreground sm:max-w-xs">
            Drafting agent
            <select className={fieldClass} value={agentId} disabled={running || usableAgents.length === 0} onChange={(event) => setAgentId(event.target.value)}>
              {usableAgents.length === 0 ? <option value="">No agents available</option> : null}
              {usableAgents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </select>
          </label>
        ) : <span className="text-xs text-muted-foreground">The agent is picked by role.</span>}
        <Button size="sm" onClick={() => void generate()} disabled={blocked}>
          <Sparkles className="mr-1.5 h-3.5 w-3.5" />
          {busy ? "Starting…" : running ? "Drafting…" : hasDraft ? "Regenerate with AI" : "Generate with AI"}
        </Button>
      </div>
      {disabledReason ? <p className="text-xs text-muted-foreground">{disabledReason}</p> : null}
      {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
    </section>
  );
}
