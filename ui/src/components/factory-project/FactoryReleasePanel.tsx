import { useState } from "react";
import { CircleAlert, CircleCheck, CircleDashed, Download, Lock, Rocket } from "lucide-react";
import {
  MIN_FACTORY_RELEASE_OVERRIDE_LENGTH,
  formatFactoryReleaseReport,
  type FactoryReleaseCheck,
  type FactoryReleaseStatus,
} from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "../../lib/utils";
import { StatusBadge } from "../StatusBadge";
import { factoryProjectsApi, type FactoryRelease, type FactoryReleaseRecord } from "../../api/factory-projects";

const STATUS_BADGE: Record<FactoryReleaseStatus, { status: string; label: string }> = {
  in_review: { status: "pending_approval", label: "awaiting sign-off" },
  approved: { status: "approved", label: "signed off" },
  rejected: { status: "revision_requested", label: "rejected" },
  cancelled: { status: "cancelled", label: "cancelled" },
};

function CheckList({ checks }: { checks: FactoryReleaseCheck[] }) {
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {checks.map((check) => (
        <li
          key={check.key}
          className={cn(
            "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
            check.passed ? "border-(--status-task-done)/40" : check.level === "required" ? "border-destructive/50 bg-destructive/5" : "border-border",
          )}
        >
          {check.passed
            ? <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-(--status-task-done)" />
            : check.level === "required" ? <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive" /> : <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
          <span className="min-w-0">
            <span className="block font-medium">{check.label}</span>
            <span className="block text-muted-foreground">{check.level} · {check.detail}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function downloadReport(projectName: string, release: FactoryReleaseRecord) {
  const markdown = formatFactoryReleaseReport({
    projectName, version: release.version, status: release.status, notes: release.notes, readiness: release.readiness,
    overrideReason: release.overrideReason, decisionNote: release.decisionNote, requestedAt: release.createdAt, decidedAt: release.decidedAt,
  });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }));
  link.download = `release-${projectName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${release.version}.md`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** Release readiness report and board sign-off of a release version. */
export function FactoryReleasePanel({
  companyId,
  projectId,
  data,
  onChange,
}: {
  companyId: string;
  projectId: string;
  data: FactoryRelease;
  onChange: (next: FactoryRelease) => void;
}) {
  const [version, setVersion] = useState("");
  const [notes, setNotes] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { readiness } = data;
  const inReview = data.releases.find((release) => release.status === "in_review");
  const failedRequired = readiness.checks.filter((check) => check.level === "required" && !check.passed);
  const needsOverride = failedRequired.length > 0;
  const overrideValid = !needsOverride || overrideReason.trim().length >= MIN_FACTORY_RELEASE_OVERRIDE_LENGTH;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onChange(await factoryProjectsApi.submitRelease(companyId, projectId, {
        version: version.trim(), notes: notes.trim(), ...(needsOverride ? { overrideReason: overrideReason.trim() } : {}),
      }));
      setVersion("");
      setNotes("");
      setOverrideReason("");
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Unable to submit the release.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-xl border border-border bg-card p-4" aria-label="Release readiness">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Rocket className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold">Release readiness</h2>
          </div>
          <StatusBadge status={readiness.ready ? "approved" : "blocked"} label={readiness.ready ? "ready" : `${failedRequired.length} required check${failedRequired.length === 1 ? "" : "s"} failing`} />
        </div>
        <p className="text-xs text-muted-foreground">
          Computed live from the specification, documents, test results, security findings, design and open tasks. Required checks gate the sign-off; advisory ones are shown to the approver.
        </p>
        <CheckList checks={readiness.checks} />
      </section>

      {inReview ? (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4" aria-label="Release in review">
          <p className="text-sm">Release <span className="font-semibold">{inReview.version}</span> is waiting for sign-off.</p>
          {inReview.approvalId ? (
            <Button size="sm" variant="outline" asChild><Link to={`/approvals/${inReview.approvalId}`}><Lock className="mr-1.5 h-3.5 w-3.5" />Open approval</Link></Button>
          ) : null}
        </section>
      ) : (
        <form onSubmit={(event) => void submit(event)} className="space-y-3 rounded-xl border border-border bg-card p-4" aria-label="Request release sign-off">
          <h3 className="text-sm font-semibold">Request release sign-off</h3>
          <label className="block space-y-1 text-xs font-medium">Version
            <Input value={version} onChange={(event) => setVersion(event.target.value)} required maxLength={50} placeholder="1.0.0" />
          </label>
          <label className="block space-y-1 text-xs font-medium">Release notes
            <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={20000} className="min-h-24" placeholder="What is in this release, known issues, rollout plan…" />
          </label>
          {needsOverride ? (
            <label className="block space-y-1 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs font-medium">
              Override reason (required checks are failing; the approver sees this)
              <Textarea
                value={overrideReason}
                onChange={(event) => setOverrideReason(event.target.value)}
                maxLength={2000}
                className="min-h-16"
                placeholder={`Why release anyway (at least ${MIN_FACTORY_RELEASE_OVERRIDE_LENGTH} characters)`}
              />
            </label>
          ) : null}
          {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy || !version.trim() || !overrideValid}>
              <Rocket className="mr-1.5 h-3.5 w-3.5" />{busy ? "Submitting…" : needsOverride ? "Submit with override" : "Submit for sign-off"}
            </Button>
          </div>
        </form>
      )}

      <section className="space-y-2" aria-label="Release history">
        <h3 className="text-sm font-semibold">Releases ({data.releases.length})</h3>
        {data.releases.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">No releases yet.</p>
        ) : (
          <ul className="space-y-2">
            {data.releases.map((release) => (
              <li key={release.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
                <span className="font-mono text-sm font-semibold">{release.version}</span>
                <StatusBadge status={STATUS_BADGE[release.status].status} label={STATUS_BADGE[release.status].label} />
                {!release.ready ? <span className="text-xs text-destructive">override: {release.overrideReason}</span> : null}
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {new Date(release.createdAt).toLocaleDateString()}{release.decisionNote ? ` · ${release.decisionNote}` : ""}
                </span>
                <Button size="sm" variant="ghost" onClick={() => downloadReport(data.project.name, release)}><Download className="mr-1.5 h-3.5 w-3.5" />Report</Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
