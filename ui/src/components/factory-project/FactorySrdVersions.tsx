import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Diff, Minus, PencilLine, Plus } from "lucide-react";
import { compareFactoryRequirements, type DocumentRevision, type FactorySrdVersion } from "@paperclipai/shared";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { factoryProjectsApi } from "../../api/factory-projects";
import { DocumentDiffModal } from "../DocumentDiffModal";

const FIELD_LABELS = { priority: "priority", kind: "kind", description: "description", acceptanceCriteria: "acceptance criteria" } as const;

function versionLabel(version: FactorySrdVersion) {
  const tags = [version.approved ? "approved" : null, version.current ? "current" : null].filter(Boolean).join(", ");
  return `v${version.version}${tags ? ` (${tags})` : ""}`;
}

/** SRD versions as revisions, so Paperclip's document diff can compare their text. */
function asRevisions(versions: FactorySrdVersion[]): DocumentRevision[] {
  return versions.map((version) => ({
    id: `srd-v${version.version}`,
    companyId: "",
    documentId: "srd",
    issueId: "",
    key: "srd",
    revisionNumber: version.version,
    title: `SRD v${version.version}`,
    format: "markdown",
    body: version.body,
    changeSummary: version.feedback,
    createdByAgentId: version.agentId,
    createdByUserId: null,
    createdAt: new Date(version.createdAt),
  }));
}

/**
 * What changed between two SRD versions: requirements added, removed and
 * changed, the change request that led to it, and the full text diff.
 */
export function FactorySrdVersions({ companyId, projectId, srdVersion }: { companyId: string; projectId: string; srdVersion: number }) {
  const query = useQuery({
    queryKey: ["factory-srd-versions", companyId, projectId, srdVersion],
    queryFn: () => factoryProjectsApi.srdVersions(companyId, projectId),
  });
  const versions = query.data ?? [];
  const [toVersion, setToVersion] = useState<number | null>(null);
  const [fromVersion, setFromVersion] = useState<number | null>(null);
  const [textOpen, setTextOpen] = useState(false);

  // A new draft resets the comparison to "newest against the one before it".
  useEffect(() => {
    setToVersion(null);
    setFromVersion(null);
  }, [srdVersion]);

  const to = versions.find((item) => item.version === toVersion) ?? versions[0] ?? null;
  const from = versions.find((item) => item.version === fromVersion)
    ?? versions.find((item) => to && item.version < to.version)
    ?? null;
  const comparison = useMemo(
    () => (from && to ? compareFactoryRequirements(from.requirements, to.requirements) : null),
    [from, to],
  );
  const revisions = useMemo(() => asRevisions(versions), [versions]);

  if (query.error) {
    return <p className="text-xs text-destructive" role="alert">The SRD history could not be loaded: {query.error instanceof Error ? query.error.message : "unknown error"}</p>;
  }
  if (versions.length < 2 || !to || !from || !comparison) return null;

  const nothingChanged = comparison.added.length === 0 && comparison.removed.length === 0 && comparison.changed.length === 0;
  return (
    <div className="space-y-2.5 rounded-xl border border-border px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
          <span>Changes in</span>
          <Select value={String(to.version)} onValueChange={(value) => setToVersion(Number(value))}>
            <SelectTrigger size="sm" className="h-7 w-auto text-xs" aria-label="Newer version"><SelectValue /></SelectTrigger>
            <SelectContent>
              {versions.map((item) => <SelectItem key={item.version} value={String(item.version)} className="text-xs">{versionLabel(item)}</SelectItem>)}
            </SelectContent>
          </Select>
          <span>from</span>
          <Select value={String(from.version)} onValueChange={(value) => setFromVersion(Number(value))}>
            <SelectTrigger size="sm" className="h-7 w-auto text-xs" aria-label="Older version"><SelectValue /></SelectTrigger>
            <SelectContent>
              {versions.filter((item) => item.version !== to.version).map((item) => (
                <SelectItem key={item.version} value={String(item.version)} className="text-xs">{versionLabel(item)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" variant="outline" onClick={() => setTextOpen(true)}>
          <Diff className="mr-1.5 h-3.5 w-3.5" />Compare the text
        </Button>
      </div>

      {to.feedback ? <p className="rounded-lg bg-muted/40 px-3 py-2 text-xs">Change requested for v{to.version}: {to.feedback}</p> : null}

      <p className="text-xs text-muted-foreground">
        Requirements: {comparison.added.length} added · {comparison.removed.length} removed · {comparison.changed.length} changed · {comparison.unchanged} unchanged
      </p>
      {nothingChanged ? <p className="text-xs text-muted-foreground">The requirements are the same; only the text differs.</p> : null}
      <ul className="space-y-1 text-xs">
        {comparison.added.map((item) => (
          <li key={`added-${item.title}`} className="flex items-start gap-1.5">
            <Plus className="mt-0.5 h-3.5 w-3.5 shrink-0 text-(--status-task-done)" aria-label="Added" />
            <span><span className="text-muted-foreground">[{item.priority}]</span> {item.title}</span>
          </li>
        ))}
        {comparison.removed.map((item) => (
          <li key={`removed-${item.title}`} className="flex items-start gap-1.5">
            <Minus className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" aria-label="Removed" />
            <span className="line-through decoration-muted-foreground"><span className="text-muted-foreground">[{item.priority}]</span> {item.title}</span>
          </li>
        ))}
        {comparison.changed.map((item) => (
          <li key={`changed-${item.title}`} className="flex items-start gap-1.5">
            <PencilLine className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Changed" />
            <span>
              {item.title}{" "}
              <span className="text-muted-foreground">
                · {item.fields.map((field) => FIELD_LABELS[field]).join(", ")}
                {item.fields.includes("priority") ? ` (${item.before.priority} → ${item.after.priority})` : ""}
              </span>
            </span>
          </li>
        ))}
      </ul>

      <DocumentDiffModal
        key={`${from.version}-${to.version}`}
        documentKey="SRD"
        latestRevisionNumber={to.version}
        open={textOpen}
        onOpenChange={setTextOpen}
        revisionsQueryKey={["factory-srd-versions", companyId, projectId, srdVersion, "revisions"]}
        revisionsQueryFn={async () => revisions}
      />
    </div>
  );
}
