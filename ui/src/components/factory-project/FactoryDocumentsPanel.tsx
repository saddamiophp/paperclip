import { useEffect, useState } from "react";
import { CircleAlert, Eye, FileText, Lock, Pencil, Save, Send } from "lucide-react";
import type { FactoryDocumentKind } from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "../../lib/utils";
import { MarkdownBody } from "../MarkdownBody";
import { StatusBadge } from "../StatusBadge";
import { factoryProjectsApi, type FactoryProjectDocument } from "../../api/factory-projects";

const STATUS_BADGE: Record<FactoryProjectDocument["status"], { status: string; label: string }> = {
  draft: { status: "draft", label: "draft" },
  in_review: { status: "pending_approval", label: "in review" },
  approved: { status: "approved", label: "approved" },
  changes_requested: { status: "revision_requested", label: "changes requested" },
};

function DocumentEditor({
  companyId,
  projectId,
  document,
  onChange,
}: {
  companyId: string;
  projectId: string;
  document: FactoryProjectDocument;
  onChange: (documents: FactoryProjectDocument[]) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(document.body);
  const [busy, setBusy] = useState<"save" | "submit" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A new draft from the agent replaces what is shown when nothing is being edited.
  useEffect(() => {
    if (!editing) setBody(document.body);
  }, [document.body, document.version, editing]);

  const locked = document.status === "in_review";
  const dirty = body !== document.body;
  const badge = STATUS_BADGE[document.status];
  const approvedCurrent = document.status === "approved" && document.approvedVersion === document.version;

  async function save() {
    setBusy("save");
    setError(null);
    try {
      onChange(await factoryProjectsApi.updateDocument(companyId, projectId, document.kind, body, document.version));
      setEditing(false);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save the document.");
    } finally {
      setBusy(null);
    }
  }

  async function submit() {
    setBusy("submit");
    setError(null);
    try {
      onChange(await factoryProjectsApi.submitDocument(companyId, projectId, document.kind));
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Unable to submit the document.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <article className="factory-reveal space-y-3 rounded-xl border border-border bg-card p-4" aria-label={document.title}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <FileText className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold">{document.title}</h3>
            <StatusBadge status={badge.status} label={badge.label} />
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {document.summary} · v{document.version}
            {document.approvedVersion > 0 ? ` · approved v${document.approvedVersion}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {document.approvalId && document.status === "in_review" ? (
            <Button size="sm" variant="outline" asChild><Link to={`/approvals/${document.approvalId}`}><Lock className="mr-1.5 h-3.5 w-3.5" />Open approval</Link></Button>
          ) : null}
          {editing ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => { setBody(document.body); setEditing(false); }}>Cancel</Button>
              <Button size="sm" onClick={() => void save()} disabled={!dirty || busy !== null}><Save className="mr-1.5 h-3.5 w-3.5" />{busy === "save" ? "Saving…" : "Save"}</Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="outline" onClick={() => setEditing(true)} disabled={locked}><Pencil className="mr-1.5 h-3.5 w-3.5" />Edit</Button>
              <Button size="sm" onClick={() => void submit()} disabled={locked || approvedCurrent || busy !== null || document.body.trim().length === 0}>
                <Send className="mr-1.5 h-3.5 w-3.5" />{busy === "submit" ? "Submitting…" : "Submit for approval"}
              </Button>
            </>
          )}
        </div>
      </header>

      {document.status === "changes_requested" ? (
        <p className="flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs" role="status">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>Changes requested{document.reviewNote ? `: ${document.reviewNote}` : "."} Edit it, or regenerate it with this feedback.</span>
        </p>
      ) : null}
      {document.status === "approved" && !approvedCurrent ? (
        <p className="text-xs text-muted-foreground">Edited since approval: agents still receive approved v{document.approvedVersion} until this version is approved.</p>
      ) : null}

      {editing ? (
        <Textarea
          aria-label={`${document.title} markdown`}
          className="min-h-96 font-mono text-xs leading-5"
          value={body}
          maxLength={200000}
          onChange={(event) => setBody(event.target.value)}
        />
      ) : document.body.trim() ? (
        <div className={cn("max-h-144 overflow-auto rounded-lg border border-border bg-background px-4 py-3", locked && "opacity-90")}>
          <MarkdownBody>{document.body}</MarkdownBody>
        </div>
      ) : (
        <p className="flex items-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-sm text-muted-foreground">
          <Eye className="h-4 w-4" />Not written yet. Generate it with AI above, or click Edit to write it yourself.
        </p>
      )}
      {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
    </article>
  );
}

/** SRD and SLD for a project: read, edit and send each for approval. */
export function FactoryDocumentsPanel({
  companyId,
  projectId,
  documents,
  onChange,
}: {
  companyId: string;
  projectId: string;
  documents: FactoryProjectDocument[];
  onChange: (documents: FactoryProjectDocument[]) => void;
}) {
  const [active, setActive] = useState<FactoryDocumentKind>("srd");
  const current = documents.find((document) => document.kind === active) ?? documents[0];
  if (!current) return null;
  return (
    <div className="space-y-3">
      <div className="inline-flex rounded-lg border border-border bg-muted/30 p-0.5" role="tablist" aria-label="SDLC documents">
        {documents.map((document) => (
          <button
            key={document.kind}
            type="button"
            role="tab"
            aria-selected={document.kind === current.kind}
            className={cn(
              "rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors",
              document.kind === current.kind && "bg-background text-foreground shadow-sm",
            )}
            onClick={() => setActive(document.kind)}
          >
            {document.kind.toUpperCase()} <span className="ml-1 text-(length:--text-micro) uppercase opacity-70">{STATUS_BADGE[document.status].label}</span>
          </button>
        ))}
      </div>
      <DocumentEditor key={current.kind} companyId={companyId} projectId={projectId} document={current} onChange={onChange} />
    </div>
  );
}
