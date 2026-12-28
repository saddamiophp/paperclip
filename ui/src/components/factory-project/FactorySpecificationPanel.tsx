import { useState } from "react";
import { CircleAlert, Lock, Pencil, Plus, Send, Trash2, X } from "lucide-react";
import {
  FACTORY_REQUIREMENT_KINDS,
  FACTORY_REQUIREMENT_PRIORITIES,
  type CreateFactoryRequirementInput,
  type FactoryRequirementKind,
  type FactoryRequirementPriority,
} from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "../../lib/utils";
import { StatusBadge } from "../StatusBadge";
import { factoryProjectsApi, type FactoryRequirement, type FactorySpec } from "../../api/factory-projects";

const KIND_LABELS: Record<FactoryRequirementKind, string> = {
  functional: "Functional",
  non_functional: "Non-functional",
  constraint: "Constraint",
};
const PRIORITY_LABELS: Record<FactoryRequirementPriority, string> = {
  must: "Must have",
  should: "Should have",
  could: "Could have",
  wont: "Won't have (this time)",
};
const SPEC_BADGE: Record<FactorySpec["status"], { status: string; label: string }> = {
  draft: { status: "draft", label: "draft" },
  in_review: { status: "pending_approval", label: "in review" },
  approved: { status: "approved", label: "approved" },
  changes_requested: { status: "revision_requested", label: "changes requested" },
};

const fieldClass = "w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm text-foreground";

function emptyDraft(): CreateFactoryRequirementInput {
  return { title: "", description: "", kind: "functional", priority: "should", acceptanceCriteria: [""] };
}

function RequirementForm({
  initial,
  busy,
  onCancel,
  onSave,
}: {
  initial: CreateFactoryRequirementInput;
  busy: boolean;
  onCancel: () => void;
  onSave: (input: CreateFactoryRequirementInput) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const criteria = draft.acceptanceCriteria.length > 0 ? draft.acceptanceCriteria : [""];
  const cleaned = { ...draft, title: draft.title.trim(), acceptanceCriteria: criteria.map((item) => item.trim()).filter(Boolean) };
  return (
    <form
      className="factory-reveal space-y-3 rounded-xl border border-primary/40 bg-card p-4"
      onSubmit={(event) => { event.preventDefault(); if (cleaned.title) onSave(cleaned); }}
    >
      <label className="block space-y-1.5 text-xs text-muted-foreground">
        Title
        <Input autoFocus value={draft.title} maxLength={200} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="Users can export invoices as PDF" />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1.5 text-xs text-muted-foreground">
          Type
          <select className={fieldClass} value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as FactoryRequirementKind })}>
            {FACTORY_REQUIREMENT_KINDS.map((kind) => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}
          </select>
        </label>
        <label className="block space-y-1.5 text-xs text-muted-foreground">
          Priority
          <select className={fieldClass} value={draft.priority} onChange={(event) => setDraft({ ...draft, priority: event.target.value as FactoryRequirementPriority })}>
            {FACTORY_REQUIREMENT_PRIORITIES.map((priority) => <option key={priority} value={priority}>{PRIORITY_LABELS[priority]}</option>)}
          </select>
        </label>
      </div>
      <label className="block space-y-1.5 text-xs text-muted-foreground">
        Description
        <Textarea rows={2} value={draft.description} maxLength={5000} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
      </label>
      <fieldset className="space-y-2">
        <legend className="text-xs text-muted-foreground">Acceptance criteria</legend>
        {criteria.map((item, index) => (
          <div key={index} className="flex items-center gap-2">
            <span className="w-5 shrink-0 text-right text-xs text-muted-foreground">{index + 1}.</span>
            <Input
              aria-label={`Acceptance criterion ${index + 1}`}
              value={item}
              maxLength={1000}
              placeholder="Given … when … then …"
              onChange={(event) => setDraft({ ...draft, acceptanceCriteria: criteria.map((value, at) => at === index ? event.target.value : value) })}
            />
            <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove criterion ${index + 1}`} disabled={criteria.length === 1} onClick={() => setDraft({ ...draft, acceptanceCriteria: criteria.filter((_, at) => at !== index) })}>
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
        <Button type="button" size="sm" variant="ghost" disabled={criteria.length >= 30} onClick={() => setDraft({ ...draft, acceptanceCriteria: [...criteria, ""] })}>
          <Plus className="mr-1.5 h-3.5 w-3.5" />Add criterion
        </Button>
      </fieldset>
      <div className="flex justify-end gap-2 border-t border-border pt-3">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={busy || !cleaned.title}>{busy ? "Saving…" : "Save requirement"}</Button>
      </div>
    </form>
  );
}

function RequirementCard({
  requirement,
  locked,
  onEdit,
  onDelete,
}: {
  requirement: FactoryRequirement;
  locked: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <article className="factory-reveal group rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-start gap-2">
        <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs font-medium">{requirement.key}</span>
        <h3 className="min-w-0 flex-1 text-sm font-semibold">{requirement.title}</h3>
        <span className={cn("factory-priority rounded-full border px-2 py-0.5 text-xs", `factory-priority-${requirement.priority}`)}>{PRIORITY_LABELS[requirement.priority]}</span>
        <StatusBadge status={requirement.status === "approved" ? "approved" : "draft"} />
        {!locked ? (
          <span className="flex gap-1">
            <Button size="icon-sm" variant="ghost" aria-label={`Edit ${requirement.key}`} onClick={onEdit}><Pencil className="h-3.5 w-3.5" /></Button>
            <Button size="icon-sm" variant="ghost" aria-label={`Delete ${requirement.key}`} onClick={onDelete}><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button>
          </span>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{KIND_LABELS[requirement.kind]}</p>
      {requirement.description ? <p className="mt-2 whitespace-pre-wrap text-sm">{requirement.description}</p> : null}
      {requirement.acceptanceCriteria.length > 0 ? (
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          {requirement.acceptanceCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}
        </ol>
      ) : (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-destructive"><CircleAlert className="h-3.5 w-3.5" />No acceptance criteria yet</p>
      )}
    </article>
  );
}

/** Requirements with stable keys, and the approval that turns them into the project's baseline. */
export function FactorySpecificationPanel({
  companyId,
  projectId,
  spec,
  onChange,
}: {
  companyId: string;
  projectId: string;
  spec: FactorySpec;
  onChange: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const locked = spec.status === "in_review";
  const badge = SPEC_BADGE[spec.status];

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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold">Specification</p>
            <StatusBadge status={badge.status} label={badge.label} />
            {spec.baselineVersion > 0 ? <span className="text-xs text-muted-foreground">Approved baseline v{spec.baselineVersion}</span> : null}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {locked
              ? "Waiting for a board decision. Requirements are locked until then."
              : spec.status === "approved"
                ? "These requirements are the approved baseline. Editing any of them starts a new draft that needs approval again."
                : "Requirements stay drafts until the specification is approved."}
          </p>
        </div>
        {locked && spec.approvalId ? (
          <Button size="sm" variant="outline" asChild><Link to={`/approvals/${spec.approvalId}`}><Lock className="mr-1.5 h-3.5 w-3.5" />Open approval</Link></Button>
        ) : (
          <>
            <Button size="sm" variant="outline" onClick={() => { setEditing("new"); setMessage(null); }} disabled={busy || editing !== null}><Plus className="mr-1.5 h-3.5 w-3.5" />Add requirement</Button>
            <Button size="sm" onClick={() => void run(() => factoryProjectsApi.submitSpec(companyId, projectId), "Submitted for approval. A board member decides in Approvals.")} disabled={busy || spec.requirements.length === 0 || spec.status === "approved"}>
              <Send className="mr-1.5 h-3.5 w-3.5" />Submit for approval
            </Button>
          </>
        )}
      </div>

      {spec.status === "changes_requested" ? (
        <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p className="font-medium">Changes requested</p>
          <p className="mt-1 text-muted-foreground">{spec.reviewNote || "The reviewer rejected this specification. Update the requirements and submit again."}</p>
        </div>
      ) : null}
      {message ? <p role="status" className={cn("text-sm", message.tone === "error" ? "text-destructive" : "text-muted-foreground")}>{message.text}</p> : null}

      {editing === "new" ? (
        <RequirementForm
          initial={emptyDraft()}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={(input) => void run(() => factoryProjectsApi.createRequirement(companyId, projectId, input), "Requirement added.")}
        />
      ) : null}

      {spec.requirements.length === 0 && editing !== "new" ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center">
          <p className="text-sm font-medium">No requirements yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Turn the intake answers into requirements, each with acceptance criteria a tester can check.</p>
          <Button className="mt-4" size="sm" onClick={() => setEditing("new")}><Plus className="mr-1.5 h-3.5 w-3.5" />Add the first requirement</Button>
        </div>
      ) : null}

      <div className="space-y-3">
        {spec.requirements.map((requirement) => editing === requirement.id ? (
          <RequirementForm
            key={requirement.id}
            initial={{ title: requirement.title, description: requirement.description, kind: requirement.kind, priority: requirement.priority, acceptanceCriteria: requirement.acceptanceCriteria }}
            busy={busy}
            onCancel={() => setEditing(null)}
            onSave={(input) => void run(() => factoryProjectsApi.updateRequirement(companyId, projectId, requirement.id, input), `${requirement.key} updated.`)}
          />
        ) : (
          <RequirementCard
            key={requirement.id}
            requirement={requirement}
            locked={locked || busy}
            onEdit={() => { setEditing(requirement.id); setMessage(null); }}
            onDelete={() => {
              if (window.confirm(`Delete ${requirement.key}? Its key will not be reused.`)) {
                void run(() => factoryProjectsApi.deleteRequirement(companyId, projectId, requirement.id), `${requirement.key} deleted.`);
              }
            }}
          />
        ))}
      </div>
    </div>
  );
}
