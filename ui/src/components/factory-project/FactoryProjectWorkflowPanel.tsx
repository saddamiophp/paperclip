import { useEffect, useState } from "react";
import { ArrowRight, CircleCheck, CircleDashed, Plus, Sparkles, Workflow } from "lucide-react";
import type { FactoryWorkflowTemplateId } from "@paperclipai/shared";
import { Link, useNavigate } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { cn } from "../../lib/utils";
import { StatusBadge } from "../StatusBadge";
import { factoryWorkflowsApi, type FactoryWorkflowListItem } from "../../api/factory-workflows";
import {
  factoryProjectsApi,
  type FactoryHandoff,
  type FactoryWorkflowTemplateOption,
} from "../../api/factory-projects";

type Source = { kind: "template"; id: FactoryWorkflowTemplateId } | { kind: "copy"; id: string };

/**
 * The project's delivery workflow. Workflows live inside the project, start
 * from a template that fits its scope, and run only once the specification,
 * SRD and SLD are approved; every agent step then receives that approved pack.
 */
export function FactoryProjectWorkflowPanel({ companyId, projectId }: { companyId: string; projectId: string }) {
  const navigate = useNavigate();
  const [handoff, setHandoff] = useState<FactoryHandoff | null>(null);
  const [workflows, setWorkflows] = useState<FactoryWorkflowListItem[] | null>(null);
  const [templates, setTemplates] = useState<FactoryWorkflowTemplateOption[]>([]);
  const [companyTemplates, setCompanyTemplates] = useState<FactoryWorkflowListItem[]>([]);
  const [source, setSource] = useState<Source | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      factoryProjectsApi.handoff(companyId, projectId),
      factoryProjectsApi.workflows(companyId, projectId),
      factoryProjectsApi.workflowTemplates(companyId, projectId),
      factoryWorkflowsApi.list(companyId),
    ]).then(([nextHandoff, nextWorkflows, nextTemplates, nextCompanyTemplates]) => {
      if (cancelled) return;
      setHandoff(nextHandoff);
      setWorkflows(nextWorkflows);
      setTemplates(nextTemplates);
      setCompanyTemplates(nextCompanyTemplates);
      const suggested = nextTemplates.find((template) => template.suggested) ?? nextTemplates[0];
      if (suggested) setSource({ kind: "template", id: suggested.id });
    }).catch((loadError) => {
      if (!cancelled) setError(loadError instanceof Error ? loadError.message : "Unable to load the project's workflow.");
    });
    return () => { cancelled = true; };
  }, [companyId, projectId]);

  async function create() {
    if (!source) return;
    setBusy(true);
    setError(null);
    try {
      const created = await factoryProjectsApi.createWorkflow(companyId, projectId, source.kind === "template" ? { templateId: source.id } : { fromWorkflowId: source.id });
      navigate(`/factory/projects/${projectId}/workflows/${created.id}`);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Unable to create the workflow.");
      setBusy(false);
    }
  }

  if (!workflows || !handoff) {
    return error ? <p className="text-sm text-destructive" role="alert">{error}</p> : <p className="text-sm text-muted-foreground" role="status">Loading workflow…</p>;
  }

  const checklist = [
    { label: "Specification approved", done: handoff.baselineVersion > 0, detail: handoff.baselineVersion > 0 ? `baseline v${handoff.baselineVersion}` : null },
    { label: "SRD approved", done: handoff.srdVersion > 0, detail: handoff.srdVersion > 0 ? `v${handoff.srdVersion}` : null },
    { label: "SLD approved", done: handoff.sldVersion > 0, detail: handoff.sldVersion > 0 ? `v${handoff.sldVersion}` : null },
    { label: "Decisions approved", done: handoff.decisionsVersion > 0, detail: handoff.decisionsVersion > 0 ? `v${handoff.decisionsVersion}` : "optional" },
    { label: "No critical/high security findings", done: handoff.securityBlocking === 0, detail: handoff.securityBlocking > 0 ? `${handoff.securityBlocking} open · advisory` : "advisory" },
    { label: "Design approved", done: handoff.designVersion > 0, detail: handoff.designVersion > 0 ? `v${handoff.designVersion}` : "optional" },
    { label: "Test plan approved", done: handoff.testPlanVersion > 0, detail: handoff.testPlanVersion > 0 ? `v${handoff.testPlanVersion}` : "optional" },
  ];

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-border bg-card p-4" aria-label="Hand-off readiness">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Hand-off to agents</h2>
          <StatusBadge status={handoff.ready ? "approved" : "draft"} label={handoff.ready ? "ready" : "waiting for approvals"} />
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          The workflow runs only with an approved pack. Each agent step gets the approved SRD, SLD and requirements attached to its task, plus the architecture decisions in force and the approved test plan when there are some; agents report test results back to the Tests tab.
        </p>
        <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {checklist.map((item) => (
            <li key={item.label} className={cn("flex items-center gap-2 rounded-lg border px-3 py-2 text-xs", item.done ? "border-(--status-task-done)/40" : "border-border")}>
              {item.done ? <CircleCheck className="h-4 w-4 text-(--status-task-done)" /> : <CircleDashed className="h-4 w-4 text-muted-foreground" />}
              <span className="font-medium">{item.label}</span>
              {item.detail ? <span className="ml-auto text-muted-foreground">{item.detail}</span> : null}
            </li>
          ))}
        </ul>
      </section>

      {workflows.length > 0 ? (
        <section className="space-y-2" aria-label="Project workflows">
          {workflows.map((workflow) => (
            <Link
              key={workflow.id}
              to={`/factory/projects/${projectId}/workflows/${workflow.id}`}
              className="factory-row flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 hover:border-primary/40"
            >
              <Workflow className="h-4 w-4 shrink-0 text-primary" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{workflow.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{workflow.description ?? "Project delivery workflow"} · v{workflow.currentVersion}</span>
              </span>
              <StatusBadge status={workflow.status === "active" ? "active" : "draft"} label={workflow.status} />
              <ArrowRight className="h-4 w-4 text-muted-foreground" />
            </Link>
          ))}
        </section>
      ) : null}

      <section className="space-y-3 rounded-xl border border-border bg-card p-4" aria-label="Create a workflow">
        <div>
          <h2 className="text-sm font-semibold">{workflows.length > 0 ? "Add another workflow" : "Create this project's workflow"}</h2>
          <p className="text-xs text-muted-foreground">Start from a template that fits the project's scope, then shape it in the designer and assign an agent to each step.</p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {templates.map((template) => {
            const selected = source?.kind === "template" && source.id === template.id;
            return (
              <button
                key={template.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setSource({ kind: "template", id: template.id })}
                className={cn("factory-chip flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left", selected ? "border-primary bg-primary/5" : "border-border hover:border-primary/40")}
              >
                <span className="flex w-full items-center gap-2 text-sm font-medium">
                  {template.name}
                  {template.suggested ? <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-(length:--text-micro) font-medium text-primary"><Sparkles className="h-3 w-3" />Fits this project</span> : null}
                </span>
                <span className="text-xs text-muted-foreground">{template.description}</span>
              </button>
            );
          })}
        </div>
        {companyTemplates.length > 0 ? (
          <label className="block space-y-1.5 text-xs text-muted-foreground">
            Or copy a company template
            <select
              className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm text-foreground"
              value={source?.kind === "copy" ? source.id : ""}
              onChange={(event) => setSource(event.target.value ? { kind: "copy", id: event.target.value } : null)}
            >
              <option value="">Choose a company template…</option>
              {companyTemplates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
            </select>
          </label>
        ) : null}
        <div className="flex justify-end">
          <Button size="sm" onClick={() => void create()} disabled={!source || busy}><Plus className="mr-1.5 h-3.5 w-3.5" />{busy ? "Creating…" : "Create and open designer"}</Button>
        </div>
        {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
      </section>
    </div>
  );
}
