import { useState } from "react";
import { GitBranch, Lock, Pencil, Plus, Replace, Send, Trash2, X } from "lucide-react";
import type { CreateFactoryDecisionInput } from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "../../lib/utils";
import { StatusBadge } from "../StatusBadge";
import { factoryProjectsApi, type FactoryDecision, type FactoryDecisions } from "../../api/factory-projects";

const LOG_BADGE: Record<FactoryDecisions["log"]["status"], { status: string; label: string }> = {
  draft: { status: "draft", label: "draft" },
  in_review: { status: "pending_approval", label: "in review" },
  approved: { status: "approved", label: "approved" },
  changes_requested: { status: "revision_requested", label: "changes requested" },
};

const DECISION_BADGE: Record<FactoryDecision["status"], { status: string; label: string }> = {
  draft: { status: "draft", label: "new" },
  approved: { status: "approved", label: "in force" },
  superseded: { status: "cancelled", label: "superseded" },
};

type Editing = { mode: "new" } | { mode: "edit"; decision: FactoryDecision } | { mode: "supersede"; decision: FactoryDecision } | null;

const EMPTY: CreateFactoryDecisionInput = { title: "", context: "", decision: "", consequences: "", alternatives: [], requirementKeys: [], supersedesKey: null };

function toInput(decision: FactoryDecision, supersedesKey: string | null): CreateFactoryDecisionInput {
  return {
    title: decision.title,
    context: decision.context,
    decision: decision.decision,
    consequences: decision.consequences,
    alternatives: decision.alternatives,
    requirementKeys: decision.requirementKeys,
    supersedesKey,
  };
}

function DecisionForm({
  initial,
  requirementKeys,
  busy,
  onCancel,
  onSave,
}: {
  initial: CreateFactoryDecisionInput;
  requirementKeys: string[];
  busy: boolean;
  onCancel: () => void;
  onSave: (input: CreateFactoryDecisionInput) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const alternatives = draft.alternatives.length > 0 ? draft.alternatives : [""];
  const cleaned = {
    ...draft,
    title: draft.title.trim(),
    decision: draft.decision.trim(),
    alternatives: alternatives.map((entry) => entry.trim()).filter(Boolean),
  };
  const valid = cleaned.title.length > 0 && cleaned.decision.length > 0;
  const toggleKey = (key: string) => setDraft({
    ...draft,
    requirementKeys: draft.requirementKeys.includes(key) ? draft.requirementKeys.filter((item) => item !== key) : [...draft.requirementKeys, key],
  });
  return (
    <form className="factory-reveal space-y-3 rounded-xl border border-primary/40 bg-card p-4" onSubmit={(event) => { event.preventDefault(); if (valid) onSave(cleaned); }}>
      {draft.supersedesKey ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Replace className="h-3.5 w-3.5" />Replaces <span className="font-mono">{draft.supersedesKey}</span> once approved.
        </p>
      ) : null}
      <label className="block space-y-1.5 text-xs text-muted-foreground">
        Title
        <Input autoFocus value={draft.title} maxLength={200} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="Use PostgreSQL for transactional data" />
      </label>
      <label className="block space-y-1.5 text-xs text-muted-foreground">
        Context
        <Textarea rows={3} value={draft.context} maxLength={5000} onChange={(event) => setDraft({ ...draft, context: event.target.value })} placeholder="The forces and constraints behind this choice" />
      </label>
      <label className="block space-y-1.5 text-xs text-muted-foreground">
        Decision
        <Textarea rows={3} value={draft.decision} maxLength={5000} onChange={(event) => setDraft({ ...draft, decision: event.target.value })} placeholder="What we will do" />
      </label>
      <label className="block space-y-1.5 text-xs text-muted-foreground">
        Consequences
        <Textarea rows={2} value={draft.consequences} maxLength={5000} onChange={(event) => setDraft({ ...draft, consequences: event.target.value })} placeholder="Trade-offs and follow-up work" />
      </label>
      <fieldset className="space-y-2">
        <legend className="text-xs text-muted-foreground">Alternatives considered</legend>
        {alternatives.map((entry, index) => (
          <div key={index} className="flex items-center gap-2">
            <Input aria-label={`Alternative ${index + 1}`} value={entry} maxLength={1000} onChange={(event) => setDraft({ ...draft, alternatives: alternatives.map((value, at) => at === index ? event.target.value : value) })} placeholder="Option and why it lost" />
            <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove alternative ${index + 1}`} disabled={alternatives.length === 1} onClick={() => setDraft({ ...draft, alternatives: alternatives.filter((_, at) => at !== index) })}>
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
        <Button type="button" size="sm" variant="ghost" disabled={alternatives.length >= 10} onClick={() => setDraft({ ...draft, alternatives: [...alternatives, ""] })}><Plus className="mr-1.5 h-3.5 w-3.5" />Add alternative</Button>
      </fieldset>
      {requirementKeys.length > 0 ? (
        <fieldset className="space-y-1.5">
          <legend className="text-xs text-muted-foreground">Serves requirements (optional)</legend>
          <div className="flex flex-wrap gap-1.5">
            {requirementKeys.map((key) => (
              <button key={key} type="button" role="checkbox" aria-checked={draft.requirementKeys.includes(key)} className="factory-chip rounded-full border px-2.5 py-1 font-mono text-xs" onClick={() => toggleKey(key)}>
                {key}
              </button>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={busy || !valid}>{busy ? "Saving…" : "Save decision"}</Button>
      </div>
    </form>
  );
}

function DecisionCard({
  decision,
  editable,
  canSupersede,
  onEdit,
  onDelete,
  onSupersede,
}: {
  decision: FactoryDecision;
  editable: boolean;
  canSupersede: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onSupersede: () => void;
}) {
  const badge = DECISION_BADGE[decision.status];
  const superseded = decision.status === "superseded";
  return (
    <article className={cn("factory-reveal rounded-xl border border-border bg-card p-4", superseded && "opacity-70")}>
      <div className="flex flex-wrap items-start gap-2">
        <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs font-medium">{decision.key}</span>
        <h3 className={cn("min-w-0 flex-1 text-sm font-semibold", superseded && "line-through")}>{decision.title}</h3>
        <StatusBadge status={badge.status} label={badge.label} />
        <span className="flex gap-1">
          {editable ? (
            <>
              <Button size="icon-sm" variant="ghost" aria-label={`Edit ${decision.key}`} onClick={onEdit}><Pencil className="h-3.5 w-3.5" /></Button>
              <Button size="icon-sm" variant="ghost" aria-label={`Delete ${decision.key}`} onClick={onDelete}><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button>
            </>
          ) : null}
          {canSupersede ? <Button size="sm" variant="outline" onClick={onSupersede}><Replace className="mr-1.5 h-3.5 w-3.5" />Supersede</Button> : null}
        </span>
      </div>
      {decision.supersedesKey || decision.supersededByKey || decision.requirementKeys.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          {decision.supersedesKey ? <span className="mr-2">Supersedes <span className="font-mono">{decision.supersedesKey}</span></span> : null}
          {decision.supersededByKey ? <span className="mr-2">Replaced by <span className="font-mono">{decision.supersededByKey}</span></span> : null}
          {decision.requirementKeys.map((key) => <span key={key} className="rounded-md border border-border px-1.5 py-0.5 font-mono text-(length:--text-micro)">{key}</span>)}
        </div>
      ) : null}
      <p className="mt-2 whitespace-pre-wrap text-sm">{decision.decision}</p>
      {decision.context || decision.consequences || decision.alternatives.length > 0 ? (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-xs text-muted-foreground">Context, consequences and alternatives</summary>
          {decision.context ? <p className="mt-2 whitespace-pre-wrap"><span className="text-xs text-muted-foreground">Context:</span> {decision.context}</p> : null}
          {decision.consequences ? <p className="mt-2 whitespace-pre-wrap"><span className="text-xs text-muted-foreground">Consequences:</span> {decision.consequences}</p> : null}
          {decision.alternatives.length > 0 ? (
            <div className="mt-2">
              <span className="text-xs text-muted-foreground">Alternatives considered:</span>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">{decision.alternatives.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
            </div>
          ) : null}
        </details>
      ) : null}
    </article>
  );
}

/** Architecture decision log: new decisions, their approval, and the decisions in force. */
export function FactoryDecisionsPanel({
  companyId,
  projectId,
  data,
  onChange,
}: {
  companyId: string;
  projectId: string;
  data: FactoryDecisions;
  onChange: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<Editing>(null);
  const [showSuperseded, setShowSuperseded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const { log, decisions, summary } = data;
  const locked = log.status === "in_review";
  const badge = LOG_BADGE[log.status];
  const drafts = decisions.filter((row) => row.status === "draft");
  const inForce = decisions.filter((row) => row.status === "approved");
  const superseded = decisions.filter((row) => row.status === "superseded");
  const claimed = new Set(drafts.map((row) => row.supersedesKey).filter(Boolean));

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await action();
      await onChange();
      setEditing(null);
      setMessage({ tone: "ok", text: success });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Something went wrong." });
    } finally {
      setBusy(false);
    }
  }

  const form = (initial: CreateFactoryDecisionInput, save: (input: CreateFactoryDecisionInput) => Promise<unknown>, success: string, key?: string) => (
    <DecisionForm key={key} initial={initial} requirementKeys={data.requirementKeys} busy={busy} onCancel={() => setEditing(null)} onSave={(input) => void run(() => save(input), success)} />
  );

  const card = (decision: FactoryDecision) => editing?.mode === "edit" && editing.decision.id === decision.id
    ? form(
      toInput(decision, decision.supersedesKey),
      ({ supersedesKey: _supersedesKey, ...input }) => factoryProjectsApi.updateDecision(companyId, projectId, decision.id, input),
      `${decision.key} updated.`,
      decision.id,
    )
    : (
      <DecisionCard
        key={decision.id}
        decision={decision}
        editable={decision.status === "draft" && !locked && !busy}
        canSupersede={decision.status === "approved" && !locked && !busy && editing === null && !claimed.has(decision.key)}
        onEdit={() => { setEditing({ mode: "edit", decision }); setMessage(null); }}
        onDelete={() => void run(() => factoryProjectsApi.deleteDecision(companyId, projectId, decision.id), `${decision.key} deleted.`)}
        onSupersede={() => { setEditing({ mode: "supersede", decision }); setMessage(null); }}
      />
    );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold">Decision log</p>
            <StatusBadge status={badge.status} label={badge.label} />
            {log.baselineVersion > 0 ? <span className="text-xs text-muted-foreground">Approved v{log.baselineVersion}</span> : null}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {locked ? "Waiting for a board decision. New decisions are locked until then."
              : `${summary.inForce} in force · ${summary.drafts} new · ${summary.superseded} superseded. Approved decisions never change: supersede one to replace it.`}
          </p>
        </div>
        {locked && log.approvalId ? (
          <Button size="sm" variant="outline" asChild><Link to={`/approvals/${log.approvalId}`}><Lock className="mr-1.5 h-3.5 w-3.5" />Open approval</Link></Button>
        ) : (
          <>
            <Button size="sm" variant="outline" onClick={() => { setEditing({ mode: "new" }); setMessage(null); }} disabled={busy || editing !== null}><Plus className="mr-1.5 h-3.5 w-3.5" />Add decision</Button>
            <Button size="sm" onClick={() => void run(() => factoryProjectsApi.submitDecisions(companyId, projectId), "Submitted for approval. A board member decides in Approvals.")} disabled={busy || drafts.length === 0 || !data.specApproved}>
              <Send className="mr-1.5 h-3.5 w-3.5" />Submit for approval
            </Button>
          </>
        )}
      </div>

      {log.status === "changes_requested" ? (
        <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p className="font-medium">Changes requested</p>
          <p className="mt-1 text-muted-foreground">{log.reviewNote || "The reviewer rejected these decisions. Update them and submit again."}</p>
        </div>
      ) : null}
      {!data.specApproved ? <p className="text-sm text-muted-foreground">Decisions can be drafted now and submitted once the specification is approved.</p> : null}
      {message ? <p role="status" className={cn("text-sm", message.tone === "error" ? "text-destructive" : "text-muted-foreground")}>{message.text}</p> : null}

      {editing?.mode === "new" ? form(EMPTY, (input) => factoryProjectsApi.createDecision(companyId, projectId, input), "Decision added.") : null}
      {editing?.mode === "supersede" ? form(
        toInput(editing.decision, editing.decision.key),
        (input) => factoryProjectsApi.createDecision(companyId, projectId, input),
        `Draft added. It replaces ${editing.decision.key} once approved.`,
      ) : null}

      {drafts.length > 0 ? (
        <section className="space-y-3" aria-label="New decisions">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">New, awaiting approval</h2>
          {drafts.map(card)}
        </section>
      ) : null}

      <section className="space-y-3" aria-label="Decisions in force">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">In force</h2>
        {inForce.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center">
            <GitBranch className="mx-auto h-5 w-5 text-muted-foreground" />
            <p className="mt-2 text-sm font-medium">No approved decisions yet</p>
            <p className="mt-1 text-sm text-muted-foreground">Generate decisions from the approved SLD with AI above, or add them yourself.</p>
          </div>
        ) : inForce.map(card)}
      </section>

      {superseded.length > 0 ? (
        <section className="space-y-3" aria-label="Superseded decisions">
          <Button size="sm" variant="ghost" onClick={() => setShowSuperseded(!showSuperseded)} aria-expanded={showSuperseded}>
            {showSuperseded ? "Hide" : "Show"} {superseded.length} superseded
          </Button>
          {showSuperseded ? superseded.map(card) : null}
        </section>
      ) : null}
    </div>
  );
}
