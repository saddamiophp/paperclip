import { useState } from "react";
import { Bot, CircleAlert, Download, ExternalLink, FileCheck2, Lock, Pencil, Plus, SearchCheck, ShieldAlert, ShieldCheck, Wrench } from "lucide-react";
import {
  FACTORY_SECURITY_CATEGORIES,
  FACTORY_SECURITY_SEVERITIES,
  canChangeFactorySecurityStatus,
  formatFactorySecurityReport,
  isFactorySecurityFixable,
  isFactorySecurityResolved,
  type CreateFactorySecurityFindingInput,
  type FactorySecurityCategory,
  type FactorySecurityManualStatus,
  type FactorySecuritySeverity,
  type FactorySecurityStatus,
} from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "../../lib/utils";
import { StatusBadge } from "../StatusBadge";
import { factoryProjectsApi, type FactorySecurity, type FactorySecurityEvent, type FactorySecurityFinding, type FactorySecurityTask } from "../../api/factory-projects";

const STATUS_BADGE: Record<FactorySecurityStatus, { status: string; label: string }> = {
  open: { status: "todo", label: "open" },
  in_progress: { status: "in_progress", label: "in progress" },
  fixed: { status: "in_review", label: "fixed · verify" },
  verified: { status: "approved", label: "verified" },
  risk_review: { status: "pending_approval", label: "risk in review" },
  accepted_risk: { status: "draft", label: "risk accepted" },
  false_positive: { status: "cancelled", label: "false positive" },
};

const CATEGORY_LABELS: Record<FactorySecurityCategory, string> = {
  injection: "Injection",
  authentication: "Authentication",
  access_control: "Access control",
  cryptography: "Cryptography",
  data_exposure: "Data exposure",
  dependency: "Dependency",
  configuration: "Configuration",
  logging: "Logging",
  other: "Other",
};

type Filter = "unresolved" | "resolved" | "all";

type Action =
  | { kind: "status"; to: FactorySecurityManualStatus }
  | { kind: "evidence" }
  | { kind: "risk" };

const ACTION_COPY: Record<string, { label: string; placeholder: string; required: boolean }> = {
  in_progress: { label: "Start work", placeholder: "Who is fixing it, or a link to the task (optional)", required: false },
  fixed: { label: "Mark fixed", placeholder: "What changed: PR, commit or release (optional)", required: false },
  verified: { label: "Verify fix", placeholder: "How the fix was verified: re-test, scan run, reviewer…", required: true },
  false_positive: { label: "False positive", placeholder: "Why this is not a real vulnerability", required: true },
  open: { label: "Reopen", placeholder: "Why it is open again (optional)", required: false },
  evidence: { label: "Add evidence", placeholder: "Scan result, screenshot location, test run, reviewer notes…", required: true },
  risk: { label: "Accept risk", placeholder: "Why the residual risk is acceptable and what mitigates it (at least 20 characters)", required: true },
};

const fieldClass = "w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm text-foreground";

function SeverityPill({ severity }: { severity: FactorySecuritySeverity }) {
  return <span className="factory-severity rounded-full border px-2 py-0.5 text-xs font-medium" data-severity={severity}>{severity}</span>;
}

function actorLabel(event: FactorySecurityEvent) {
  if (event.actorAgentName) return event.actorAgentName;
  if (event.actorUserId) return "Board user";
  return "System";
}

function eventLabel(event: FactorySecurityEvent) {
  if (event.type === "status_changed" && event.toStatus) return `${STATUS_BADGE[event.fromStatus ?? "open"]?.label ?? event.fromStatus} → ${STATUS_BADGE[event.toStatus].label}`;
  return { reported: "Reported", reported_again: "Reported again", evidence: "Evidence", updated: "Edited", status_changed: "Status changed" }[event.type];
}

const CLOSED_TASK_STATUSES = new Set(["done", "cancelled"]);

/** Whether an agent can be sent to fix this finding now: open, with no fix already under way. */
function canSendFix(finding: FactorySecurityFinding) {
  if (!isFactorySecurityFixable(finding.status)) return false;
  // In progress with a finished fix task: a build task owns the fix now.
  if (finding.status === "in_progress" && finding.fixTask) return false;
  return !finding.fixTask || CLOSED_TASK_STATUSES.has(finding.fixTask.status);
}

function TaskLine({ icon: Icon, label, task }: { icon: typeof Wrench; label: string; task: FactorySecurityTask }) {
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <Icon className="h-3.5 w-3.5" />
      <span>{label}</span>
      <Link to={`/issues/${task.identifier ?? task.id}`} className="font-mono text-primary hover:underline">{task.identifier ?? "task"}</Link>
      {task.agentName ? <span>· {task.agentName}</span> : null}
      <span>· {task.status.replace(/_/g, " ")}</span>
    </p>
  );
}

function FindingForm({
  initial,
  requirementKeys,
  busy,
  submitLabel,
  onCancel,
  onSave,
}: {
  initial: CreateFactorySecurityFindingInput;
  requirementKeys: string[];
  busy: boolean;
  submitLabel: string;
  onCancel: () => void;
  onSave: (input: CreateFactorySecurityFindingInput) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const valid = draft.title.trim().length > 0;
  const toggleKey = (key: string) => setDraft({
    ...draft,
    requirementKeys: draft.requirementKeys.includes(key) ? draft.requirementKeys.filter((item) => item !== key) : [...draft.requirementKeys, key],
  });
  return (
    <form className="factory-reveal space-y-3 rounded-xl border border-primary/40 bg-card p-4" onSubmit={(event) => { event.preventDefault(); if (valid) onSave({ ...draft, title: draft.title.trim() }); }}>
      <label className="block space-y-1.5 text-xs text-muted-foreground">
        Title
        <Input autoFocus value={draft.title} maxLength={200} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="SQL injection in invoice search" />
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block space-y-1.5 text-xs text-muted-foreground">
          Severity
          <select className={fieldClass} value={draft.severity} onChange={(event) => setDraft({ ...draft, severity: event.target.value as FactorySecuritySeverity })}>
            {FACTORY_SECURITY_SEVERITIES.map((severity) => <option key={severity} value={severity}>{severity}</option>)}
          </select>
        </label>
        <label className="block space-y-1.5 text-xs text-muted-foreground">
          Category
          <select className={fieldClass} value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value as FactorySecurityCategory })}>
            {FACTORY_SECURITY_CATEGORIES.map((category) => <option key={category} value={category}>{CATEGORY_LABELS[category]}</option>)}
          </select>
        </label>
        <label className="block space-y-1.5 text-xs text-muted-foreground">
          Location
          <Input value={draft.location} maxLength={500} onChange={(event) => setDraft({ ...draft, location: event.target.value })} placeholder="api/invoices/search" />
        </label>
      </div>
      <label className="block space-y-1.5 text-xs text-muted-foreground">
        Description
        <Textarea rows={3} value={draft.description} maxLength={10000} onChange={(event) => setDraft({ ...draft, description: event.target.value })} placeholder="What is exposed, to whom, and how it could be exploited" />
      </label>
      <label className="block space-y-1.5 text-xs text-muted-foreground">
        Recommendation
        <Textarea rows={2} value={draft.recommendation} maxLength={5000} onChange={(event) => setDraft({ ...draft, recommendation: event.target.value })} placeholder="How to fix it" />
      </label>
      {requirementKeys.length > 0 ? (
        <fieldset className="space-y-1.5">
          <legend className="text-xs text-muted-foreground">Affects requirements (optional)</legend>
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
        <Button type="submit" size="sm" disabled={busy || !valid}>{busy ? "Saving…" : submitLabel}</Button>
      </div>
    </form>
  );
}

function ActionForm({ action, busy, onCancel, onSave }: { action: Action; busy: boolean; onCancel: () => void; onSave: (note: string, url: string) => void }) {
  const [note, setNote] = useState("");
  const [url, setUrl] = useState("");
  const copy = ACTION_COPY[action.kind === "status" ? action.to : action.kind]!;
  const minimum = action.kind === "risk" ? 20 : 1;
  const valid = !copy.required || note.trim().length >= minimum;
  return (
    <div className="factory-reveal mt-3 space-y-2 rounded-lg border border-border bg-muted/30 p-3">
      <p className="text-xs font-medium">{copy.label}{action.kind === "risk" ? " (needs board approval)" : ""}</p>
      <Textarea autoFocus rows={2} value={note} maxLength={5000} onChange={(event) => setNote(event.target.value)} placeholder={copy.placeholder} />
      {action.kind !== "risk" ? <Input value={url} maxLength={2000} onChange={(event) => setUrl(event.target.value)} placeholder="Evidence link (optional): https://…" /> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="button" size="sm" disabled={busy || !valid} onClick={() => onSave(note.trim(), url.trim())}>{busy ? "Saving…" : copy.label}</Button>
      </div>
    </div>
  );
}

function FindingCard({
  finding,
  busy,
  action,
  onAction,
  onCancelAction,
  onSubmitAction,
  onEdit,
  onFix,
}: {
  finding: FactorySecurityFinding;
  busy: boolean;
  action: Action | null;
  onAction: (action: Action) => void;
  onCancelAction: () => void;
  onSubmitAction: (action: Action, note: string, url: string) => void;
  onEdit: () => void;
  onFix: () => void;
}) {
  const badge = STATUS_BADGE[finding.status];
  const transitions = (["in_progress", "fixed", "verified", "false_positive", "open"] as const)
    .filter((to) => canChangeFactorySecurityStatus(finding.status, to, "user"));
  const canAcceptRisk = !isFactorySecurityResolved(finding.status) && finding.status !== "risk_review";
  return (
    <article className={cn("factory-reveal rounded-xl border border-border bg-card p-4", isFactorySecurityResolved(finding.status) && "opacity-80")}>
      <div className="flex flex-wrap items-start gap-2">
        <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs font-medium">{finding.key}</span>
        <SeverityPill severity={finding.severity} />
        <h3 className="min-w-0 flex-1 text-sm font-semibold">{finding.title}</h3>
        <StatusBadge status={badge.status} label={badge.label} />
        {finding.status !== "risk_review" ? (
          <Button size="icon-sm" variant="ghost" aria-label={`Edit ${finding.key}`} onClick={onEdit} disabled={busy}><Pencil className="h-3.5 w-3.5" /></Button>
        ) : null}
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        {CATEGORY_LABELS[finding.category]}{finding.location ? <> · <span className="font-mono">{finding.location}</span></> : null}
        {finding.requirementKeys.length > 0 ? <> · {finding.requirementKeys.join(", ")}</> : null}
      </p>
      {finding.description ? <p className="mt-2 whitespace-pre-wrap text-sm">{finding.description}</p> : null}
      {finding.recommendation ? <p className="mt-2 whitespace-pre-wrap text-sm"><span className="text-xs text-muted-foreground">Recommendation:</span> {finding.recommendation}</p> : null}
      {finding.riskRationale && (finding.status === "risk_review" || finding.status === "accepted_risk") ? (
        <p className="mt-2 whitespace-pre-wrap text-sm"><span className="text-xs text-muted-foreground">Risk rationale:</span> {finding.riskRationale}</p>
      ) : null}
      {finding.fixTask || finding.checkTask ? (
        <div className="mt-2 space-y-0.5">
          {finding.fixTask ? <TaskLine icon={Wrench} label={finding.fixTask.title?.startsWith("Plan the fix") ? "Planned by" : "Fix"} task={finding.fixTask} /> : null}
          {finding.checkTask ? <TaskLine icon={SearchCheck} label="Re-check" task={finding.checkTask} /> : null}
          {finding.status === "fixed" ? (
            <p className="text-xs text-muted-foreground">
              {finding.checkTask && CLOSED_TASK_STATUSES.has(finding.checkTask.status)
                ? "Re-checked: read the result in the evidence trail, then verify the fix."
                : "Waiting for the re-check. You make the final verification."}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-1.5">
        {finding.status === "risk_review" && finding.approvalId ? (
          <Button size="sm" variant="outline" asChild><Link to={`/approvals/${finding.approvalId}`}><Lock className="mr-1.5 h-3.5 w-3.5" />Open approval</Link></Button>
        ) : null}
        {canSendFix(finding) ? (
          <Button size="sm" disabled={busy || action !== null} onClick={onFix}>
            <Bot className="mr-1.5 h-3.5 w-3.5" />{finding.fixTask ? "Fix again with agent" : "Fix with agent"}
          </Button>
        ) : null}
        {transitions.map((to) => (
          <Button key={to} size="sm" variant={to === "verified" ? "default" : "outline"} disabled={busy || action !== null} onClick={() => onAction({ kind: "status", to })}>
            {to === "verified" ? <ShieldCheck className="mr-1.5 h-3.5 w-3.5" /> : null}{ACTION_COPY[to]!.label}
          </Button>
        ))}
        <Button size="sm" variant="ghost" disabled={busy || action !== null} onClick={() => onAction({ kind: "evidence" })}><FileCheck2 className="mr-1.5 h-3.5 w-3.5" />Add evidence</Button>
        {canAcceptRisk ? <Button size="sm" variant="ghost" disabled={busy || action !== null} onClick={() => onAction({ kind: "risk" })}>Accept risk…</Button> : null}
      </div>
      {action ? <ActionForm action={action} busy={busy} onCancel={onCancelAction} onSave={(note, url) => onSubmitAction(action, note, url)} /> : null}

      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-xs text-muted-foreground">Evidence trail ({finding.events.length})</summary>
        <ol className="mt-2 space-y-1.5 border-l border-border pl-3">
          {finding.events.map((event) => (
            <li key={event.id} className="text-xs">
              <span className="text-muted-foreground">{new Date(event.createdAt).toLocaleString()} · {actorLabel(event)} · </span>
              <span className="font-medium">{eventLabel(event)}</span>
              {event.note ? <span className="text-muted-foreground">: {event.note}</span> : null}
              {event.url ? <a href={event.url} target="_blank" rel="noreferrer" className="ml-1 inline-flex items-center gap-0.5 text-primary hover:underline">link<ExternalLink className="h-3 w-3" /></a> : null}
              {event.sourceIssueId ? (
                <Link to={`/issues/${event.sourceIssueIdentifier ?? event.sourceIssueId}`} className="ml-1 text-primary hover:underline">{event.sourceIssueIdentifier ?? "task"}</Link>
              ) : null}
            </li>
          ))}
        </ol>
      </details>
    </article>
  );
}

const EMPTY: CreateFactorySecurityFindingInput = { title: "", severity: "medium", category: "other", description: "", location: "", recommendation: "", requirementKeys: [] };

/** Security findings register with its evidence trail and release-blocker summary. */
export function FactorySecurityPanel({
  companyId,
  projectId,
  data,
  onChange,
}: {
  companyId: string;
  projectId: string;
  data: FactorySecurity;
  onChange: () => Promise<void>;
}) {
  const [filter, setFilter] = useState<Filter>("unresolved");
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [action, setAction] = useState<{ findingId: string; action: Action } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const { summary, findings } = data;
  const sendable = findings.filter((finding) => (finding.severity === "critical" || finding.severity === "high") && canSendFix(finding)).length;
  const visible = findings
    .filter((finding) => filter === "all" || (filter === "resolved") === isFactorySecurityResolved(finding.status))
    .sort((a, b) => FACTORY_SECURITY_SEVERITIES.indexOf(a.severity) - FACTORY_SECURITY_SEVERITIES.indexOf(b.severity) || a.number - b.number);

  async function run(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await work();
      await onChange();
      setEditing(null);
      setAction(null);
      setMessage({ tone: "ok", text: success });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Something went wrong." });
    } finally {
      setBusy(false);
    }
  }

  function submitAction(finding: FactorySecurityFinding, next: Action, note: string, url: string) {
    const link = url ? { url } : {};
    if (next.kind === "evidence") {
      void run(() => factoryProjectsApi.addSecurityEvidence(companyId, projectId, finding.id, { note, ...link }), `Evidence added to ${finding.key}.`);
    } else if (next.kind === "risk") {
      void run(() => factoryProjectsApi.requestSecurityRiskAcceptance(companyId, projectId, finding.id, { rationale: note }), `Risk acceptance for ${finding.key} sent to the board.`);
    } else {
      void run(() => factoryProjectsApi.changeSecurityStatus(companyId, projectId, finding.id, { status: next.to, note, ...link }), `${finding.key} is now ${STATUS_BADGE[next.to].label}.`);
    }
  }

  function downloadReport() {
    const markdown = formatFactorySecurityReport({
      projectName: data.project.name,
      generatedAt: new Date(),
      findings: findings.map((finding) => ({ ...finding, events: finding.events.map((event) => ({ ...event, actor: actorLabel(event) })) })),
    });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }));
    link.download = `security-evidence-${data.project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.md`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {summary.blocking > 0 ? <ShieldAlert className="h-4 w-4 text-destructive" /> : <ShieldCheck className="h-4 w-4 text-(--status-task-done)" />}
            <p className="text-sm font-semibold">{summary.blocking > 0 ? `${summary.blocking} critical/high finding${summary.blocking === 1 ? "" : "s"} block release` : "No release-blocking findings"}</p>
          </div>
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{summary.unresolved} unresolved of {summary.total}</span>
            {FACTORY_SECURITY_SEVERITIES.filter((severity) => summary.unresolvedBySeverity[severity] > 0).map((severity) => (
              <span key={severity}><span className="tabular-nums text-foreground">{summary.unresolvedBySeverity[severity]}</span> {severity}</span>
            ))}
            {summary.awaitingVerification > 0 ? <span>{summary.awaitingVerification} fixed, awaiting verification</span> : null}
          </p>
        </div>
        {sendable > 0 ? (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void run(async () => {
              const result = await factoryProjectsApi.requestBlockingSecurityFixes(companyId, projectId);
              return result;
            }, `Sent ${sendable} blocking finding${sendable === 1 ? "" : "s"} to agents to fix.`)}
          >
            <Bot className="mr-1.5 h-3.5 w-3.5" />Send {sendable} blocking to agents
          </Button>
        ) : null}
        <Button size="sm" variant="outline" onClick={downloadReport} disabled={findings.length === 0}><Download className="mr-1.5 h-3.5 w-3.5" />Evidence report</Button>
        <Button size="sm" onClick={() => { setEditing("new"); setMessage(null); }} disabled={busy || editing !== null}><Plus className="mr-1.5 h-3.5 w-3.5" />Report finding</Button>
      </div>

      {message ? <p role="status" className={cn("text-sm", message.tone === "error" ? "text-destructive" : "text-muted-foreground")}>{message.text}</p> : null}
      {data.importWarnings.length > 0 ? (
        <details className="rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs">
          <summary className="flex cursor-pointer items-center gap-1.5"><CircleAlert className="h-3.5 w-3.5 text-amber-600" />Some agent security reports could not be fully used</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{data.importWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        </details>
      ) : null}

      {editing === "new" ? (
        <FindingForm
          initial={EMPTY}
          requirementKeys={data.requirementKeys}
          busy={busy}
          submitLabel="Report finding"
          onCancel={() => setEditing(null)}
          onSave={(input) => void run(() => factoryProjectsApi.createSecurityFinding(companyId, projectId, input), "Finding reported.")}
        />
      ) : null}

      <div className="flex gap-1" role="radiogroup" aria-label="Show findings">
        {(["unresolved", "resolved", "all"] as const).map((value) => (
          <button key={value} type="button" role="radio" aria-checked={filter === value} className="factory-chip rounded-full border px-3 py-1 text-xs capitalize" onClick={() => setFilter(value)}>
            {value}
          </button>
        ))}
      </div>

      <section className="space-y-3" aria-label="Security findings">
        {visible.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center">
            <ShieldCheck className="mx-auto h-5 w-5 text-muted-foreground" />
            <p className="mt-2 text-sm font-medium">{findings.length === 0 ? "No security findings yet" : `No ${filter} findings`}</p>
            {findings.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">Run an AI security review above. Delivery agents also report findings from their tasks.</p> : null}
          </div>
        ) : visible.map((finding) => editing === finding.id ? (
          <FindingForm
            key={finding.id}
            initial={{ title: finding.title, severity: finding.severity, category: finding.category, description: finding.description, location: finding.location, recommendation: finding.recommendation, requirementKeys: finding.requirementKeys }}
            requirementKeys={data.requirementKeys}
            busy={busy}
            submitLabel="Save changes"
            onCancel={() => setEditing(null)}
            onSave={(input) => void run(() => factoryProjectsApi.updateSecurityFinding(companyId, projectId, finding.id, input), `${finding.key} updated.`)}
          />
        ) : (
          <FindingCard
            key={finding.id}
            finding={finding}
            busy={busy}
            action={action?.findingId === finding.id ? action.action : null}
            onAction={(next) => { setAction({ findingId: finding.id, action: next }); setMessage(null); }}
            onCancelAction={() => setAction(null)}
            onSubmitAction={(next, note, url) => submitAction(finding, next, note, url)}
            onEdit={() => { setEditing(finding.id); setMessage(null); }}
            onFix={() => void run(() => factoryProjectsApi.requestSecurityFix(companyId, projectId, finding.id), `${finding.key} sent to an agent to fix.`)}
          />
        ))}
      </section>
    </div>
  );
}
