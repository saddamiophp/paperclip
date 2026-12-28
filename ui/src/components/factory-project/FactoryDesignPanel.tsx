import { useEffect, useState } from "react";
import { CircleAlert, Download, ExternalLink, Eye, Lock, Palette, Pencil, Plus, Save, Send, Trash2 } from "lucide-react";
import {
  FACTORY_DESIGN_ARTIFACT_KINDS,
  MAX_FACTORY_DESIGN_BRIEF_LENGTH,
  formatFactoryDesignPack,
  type FactoryDesignArtifactKind,
  type FactoryDesignStatus,
} from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "../../lib/utils";
import { MarkdownBody } from "../MarkdownBody";
import { StatusBadge } from "../StatusBadge";
import { factoryProjectsApi, type FactoryDesign, type FactoryDesignArtifact } from "../../api/factory-projects";

const STATUS_BADGE: Record<FactoryDesignStatus, { status: string; label: string }> = {
  draft: { status: "draft", label: "draft" },
  in_review: { status: "pending_approval", label: "in review" },
  approved: { status: "approved", label: "approved" },
  changes_requested: { status: "revision_requested", label: "changes requested" },
};

const KIND_LABELS: Record<FactoryDesignArtifactKind, string> = {
  wireframe: "Wireframe",
  mockup: "Mockup",
  prototype: "Prototype",
  user_flow: "User flow",
  style_guide: "Style guide",
  asset: "Asset",
  other: "Other",
};

const fieldClass = "w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm text-foreground";

function errorText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function parseKeys(value: string) {
  return [...new Set(value.split(/[\s,]+/).map((key) => key.trim().toUpperCase()).filter(Boolean))];
}

function BriefEditor({ companyId, projectId, data, onChange }: { companyId: string; projectId: string; data: FactoryDesign; onChange: (next: FactoryDesign) => void }) {
  const { brief } = data;
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(brief.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A new draft from the agent replaces what is shown when nothing is being edited.
  useEffect(() => {
    if (!editing) setBody(brief.body);
  }, [brief.body, brief.version, editing]);

  const locked = brief.status === "in_review";

  async function save() {
    setBusy(true);
    setError(null);
    try {
      onChange(await factoryProjectsApi.updateDesignBrief(companyId, projectId, body, brief.version));
      setEditing(false);
    } catch (saveError) {
      setError(errorText(saveError, "Unable to save the brief."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="space-y-3 rounded-xl border border-border bg-card p-4" aria-label="Design brief">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">Design brief</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Personas, journeys, screens, states, accessibility and visual direction · v{brief.version}
            {brief.approvedVersion > 0 ? ` · approved v${brief.approvedVersion}` : ""}
          </p>
        </div>
        {editing ? (
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => { setBody(brief.body); setEditing(false); }}>Cancel</Button>
            <Button size="sm" onClick={() => void save()} disabled={busy || body === brief.body}><Save className="mr-1.5 h-3.5 w-3.5" />{busy ? "Saving…" : "Save"}</Button>
          </div>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setEditing(true)} disabled={locked}><Pencil className="mr-1.5 h-3.5 w-3.5" />Edit</Button>
        )}
      </header>
      {editing ? (
        <Textarea
          aria-label="Design brief markdown"
          className="min-h-96 font-mono text-xs leading-5"
          value={body}
          maxLength={MAX_FACTORY_DESIGN_BRIEF_LENGTH}
          onChange={(event) => setBody(event.target.value)}
        />
      ) : brief.body.trim() ? (
        <div className="max-h-144 overflow-auto rounded-lg border border-border bg-background px-4 py-3">
          <MarkdownBody>{brief.body}</MarkdownBody>
        </div>
      ) : (
        <p className="flex items-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-sm text-muted-foreground">
          <Eye className="h-4 w-4" />Not written yet. Draft it with AI above, or click Edit to write it yourself.
        </p>
      )}
      {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
    </article>
  );
}

function ArtifactForm({
  requirementKeys,
  onSubmit,
  onCancel,
}: {
  requirementKeys: string[];
  onSubmit: (input: { title: string; kind: FactoryDesignArtifactKind; description: string; requirementKeys: string[]; url: string; note: string }) => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<FactoryDesignArtifactKind>("mockup");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [keys, setKeys] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ title: title.trim(), kind, url: url.trim(), description: description.trim(), requirementKeys: parseKeys(keys), note: note.trim() });
    } catch (submitError) {
      setError(errorText(submitError, "Unable to add the artifact."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3 rounded-xl border border-primary/40 bg-card p-4" aria-label="New design artifact">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-medium">Title
          <Input value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={200} placeholder="Invoice list — desktop" />
        </label>
        <label className="space-y-1 text-xs font-medium">Kind
          <select className={fieldClass} value={kind} onChange={(event) => setKind(event.target.value as FactoryDesignArtifactKind)}>
            {FACTORY_DESIGN_ARTIFACT_KINDS.map((value) => <option key={value} value={value}>{KIND_LABELS[value]}</option>)}
          </select>
        </label>
      </div>
      <label className="block space-y-1 text-xs font-medium">Link (Figma, prototype, image…)
        <Input type="url" value={url} onChange={(event) => setUrl(event.target.value)} required placeholder="https://" />
      </label>
      <label className="block space-y-1 text-xs font-medium">Description
        <Textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={4000} className="min-h-16" />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-medium">Requirements
          <Input value={keys} onChange={(event) => setKeys(event.target.value)} placeholder={requirementKeys.slice(0, 3).join(", ") || "REQ-001"} />
        </label>
        <label className="space-y-1 text-xs font-medium">Version note
          <Input value={note} onChange={(event) => setNote(event.target.value)} maxLength={2000} placeholder="First pass" />
        </label>
      </div>
      {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={busy}>{busy ? "Adding…" : "Add artifact"}</Button>
      </div>
    </form>
  );
}

function ArtifactCard({
  artifact,
  locked,
  inReview,
  onAddVersion,
  onDelete,
}: {
  artifact: FactoryDesignArtifact;
  locked: boolean;
  inReview: boolean;
  onAddVersion: (input: { url: string; note: string }) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = artifact.versions[artifact.versions.length - 1];
  const pending = artifact.latestVersion > artifact.approvedVersion;

  async function run(work: () => Promise<void>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await work();
      setAdding(false);
      setUrl("");
      setNote("");
    } catch (runError) {
      setError(errorText(runError, fallback));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="space-y-2 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-muted-foreground">{artifact.key}</span>
            <span className="text-sm font-medium">{artifact.title}</span>
            <span className="rounded-full border border-border px-2 py-0.5 text-(length:--text-micro) text-muted-foreground">{KIND_LABELS[artifact.kind]}</span>
            {artifact.approvedVersion > 0 ? <StatusBadge status="approved" label={`approved v${artifact.approvedVersion}`} /> : null}
            {pending ? <StatusBadge status={inReview ? "pending_approval" : "draft"} label={inReview ? "in review" : `v${artifact.latestVersion} unapproved`} /> : null}
          </div>
          {artifact.description ? <p className="mt-1 text-xs text-muted-foreground">{artifact.description}</p> : null}
          {artifact.requirementKeys.length > 0 ? <p className="mt-1 font-mono text-(length:--text-micro) text-muted-foreground">{artifact.requirementKeys.join(" · ")}</p> : null}
        </div>
        <div className="flex gap-2">
          {latest ? (
            <Button size="sm" variant="outline" asChild>
              <a href={latest.url} target="_blank" rel="noreferrer noopener"><ExternalLink className="mr-1.5 h-3.5 w-3.5" />Open v{latest.version}</a>
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => setAdding((value) => !value)}><Plus className="mr-1.5 h-3.5 w-3.5" />Version</Button>
          {artifact.approvedVersion === 0 ? (
            <Button size="sm" variant="ghost" aria-label={`Delete ${artifact.key}`} disabled={busy || locked} onClick={() => void run(onDelete, "Unable to delete the artifact.")}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          ) : null}
        </div>
      </div>
      {adding ? (
        <form
          className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
          onSubmit={(event) => { event.preventDefault(); void run(() => onAddVersion({ url: url.trim(), note: note.trim() }), "Unable to add the version."); }}
        >
          <Input type="url" aria-label="Version link" value={url} onChange={(event) => setUrl(event.target.value)} required placeholder="https://" />
          <Input aria-label="Version note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={2000} placeholder="What changed" />
          <Button type="submit" size="sm" disabled={busy}>{busy ? "Adding…" : "Add version"}</Button>
        </form>
      ) : null}
      {artifact.versions.length > 1 ? (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">History ({artifact.versions.length} versions)</summary>
          <ol className="mt-2 space-y-1">
            {[...artifact.versions].reverse().map((version) => (
              <li key={version.id} className="flex flex-wrap items-center gap-2">
                <span className={cn("font-mono", version.version === artifact.approvedVersion && "font-semibold text-foreground")}>v{version.version}</span>
                <a href={version.url} target="_blank" rel="noreferrer noopener" className="truncate text-primary underline-offset-2 hover:underline">{version.url}</a>
                {version.note ? <span className="text-muted-foreground">{version.note}</span> : null}
                <span className="text-muted-foreground">
                  · {version.createdByAgentName ?? (version.createdByUserId ? "Board user" : "System")}
                  {version.sourceIssueIdentifier ? ` on ${version.sourceIssueIdentifier}` : ""} · {new Date(version.createdAt).toLocaleDateString()}
                </span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
    </li>
  );
}

/** Design brief and versioned design artifacts, approved together as one package. */
export function FactoryDesignPanel({
  companyId,
  projectId,
  data,
  onChange,
}: {
  companyId: string;
  projectId: string;
  data: FactoryDesign;
  onChange: (next: FactoryDesign) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { brief } = data;
  const badge = STATUS_BADGE[brief.status];
  const inReview = brief.status === "in_review";
  const hasChanges = data.pendingChanges.brief || data.pendingChanges.artifacts.length > 0;

  async function submit() {
    setSubmitting(true);
    setError(null);
    try {
      onChange(await factoryProjectsApi.submitDesign(companyId, projectId));
    } catch (submitError) {
      setError(errorText(submitError, "Unable to submit the design."));
    } finally {
      setSubmitting(false);
    }
  }

  function downloadPack() {
    const markdown = formatFactoryDesignPack({ projectName: data.project.name, generatedAt: new Date(), brief, artifacts: data.artifacts });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }));
    link.download = `design-pack-${data.project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.md`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Palette className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold">Design package</h2>
            <StatusBadge status={badge.status} label={badge.label} />
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            The brief and the current version of every artifact are approved together. Agents receive only approved versions.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={downloadPack} disabled={!brief.body.trim() && data.artifacts.length === 0}><Download className="mr-1.5 h-3.5 w-3.5" />Design pack</Button>
          {inReview && brief.approvalId ? (
            <Button size="sm" variant="outline" asChild><Link to={`/approvals/${brief.approvalId}`}><Lock className="mr-1.5 h-3.5 w-3.5" />Open approval</Link></Button>
          ) : (
            <Button size="sm" onClick={() => void submit()} disabled={submitting || !data.specApproved || !brief.body.trim() || !hasChanges}>
              <Send className="mr-1.5 h-3.5 w-3.5" />{submitting ? "Submitting…" : "Submit for approval"}
            </Button>
          )}
        </div>
      </section>

      {!data.specApproved ? (
        <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">Approve the specification first; the design is traced to its requirements.</p>
      ) : null}
      {brief.status === "changes_requested" ? (
        <p className="flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs" role="status">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>Changes requested{brief.reviewNote ? `: ${brief.reviewNote}` : "."} Edit the brief or add new artifact versions, then submit again.</span>
        </p>
      ) : null}
      {brief.approvedVersion > 0 && hasChanges && !inReview ? (
        <p className="text-xs text-muted-foreground">
          Changed since approval{data.pendingChanges.artifacts.length > 0 ? ` (${data.pendingChanges.artifacts.join(", ")})` : ""}: agents still receive the approved brief v{brief.approvedVersion} and approved artifact versions.
        </p>
      ) : null}
      {data.importWarnings.length > 0 ? (
        <ul className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs" role="status">
          {data.importWarnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>
      ) : null}
      {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}

      <BriefEditor companyId={companyId} projectId={projectId} data={data} onChange={onChange} />

      <section className="space-y-3" aria-label="Design artifacts">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Artifacts ({data.artifacts.length})</h3>
          {!creating ? <Button size="sm" variant="outline" onClick={() => setCreating(true)}><Plus className="mr-1.5 h-3.5 w-3.5" />Add artifact</Button> : null}
        </div>
        {creating ? (
          <ArtifactForm
            requirementKeys={data.requirementKeys}
            onCancel={() => setCreating(false)}
            onSubmit={async (input) => {
              onChange(await factoryProjectsApi.createDesignArtifact(companyId, projectId, input));
              setCreating(false);
            }}
          />
        ) : null}
        {data.artifacts.length === 0 && !creating ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
            No artifacts yet. Link wireframes, mockups or prototypes here; designer agents can also report them from their tasks.
          </p>
        ) : (
          <ul className="space-y-2">
            {data.artifacts.map((artifact) => (
              <ArtifactCard
                key={artifact.id}
                artifact={artifact}
                locked={inReview}
                inReview={inReview && data.pendingChanges.artifacts.includes(artifact.key)}
                onAddVersion={async (input) => onChange(await factoryProjectsApi.addDesignArtifactVersion(companyId, projectId, artifact.id, input))}
                onDelete={async () => onChange(await factoryProjectsApi.deleteDesignArtifact(companyId, projectId, artifact.id))}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
