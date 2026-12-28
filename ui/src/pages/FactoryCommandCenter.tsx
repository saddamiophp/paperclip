import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Factory, FolderKanban, RefreshCw, ShieldCheck, Workflow } from "lucide-react";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { useCompany } from "../context/CompanyContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { StatusBadge } from "../components/StatusBadge";
import { factoryRunStatusBadge } from "../components/FactoryWorkflowRunsPanel";
import { cn } from "../lib/utils";
import { factoryProjectsApi, type FactoryCommandCenter as Overview, type FactoryCommandCenterProject } from "../api/factory-projects";

const SPEC_BADGE: Record<FactoryCommandCenterProject["spec"]["status"], { status: string; label: string }> = {
  draft: { status: "draft", label: "draft" },
  in_review: { status: "pending_approval", label: "in review" },
  approved: { status: "approved", label: "approved" },
  changes_requested: { status: "revision_requested", label: "changes requested" },
};

const STATUS_BADGE_LABEL: Record<string, string> = { draft: "draft", in_review: "in review", approved: "approved", changes_requested: "changes requested" };

type ProjectTab = "intake" | "spec" | "docs" | "design" | "decisions" | "tests" | "security" | "workflow" | "release";

/** The one next action for a project, so the table reads as a to-do list. */
function nextStep(project: FactoryCommandCenterProject): { label: string; tab: ProjectTab } {
  const drafting = (kind: "intake_spec" | "sdlc_docs" | "test_plan" | "decisions" | "security_review" | "design_brief") => project.generating.includes(kind);
  if (drafting("intake_spec")) return { label: "AI is drafting the intake", tab: "intake" };
  if (project.intake.status === "not_started") return { label: "Write the brief, draft with AI", tab: "intake" };
  if (project.spec.baselineVersion === 0 || project.spec.status !== "approved") {
    if (project.intake.status === "draft") return { label: "Review and submit the intake", tab: "intake" };
    switch (project.spec.status) {
      case "in_review": return { label: "Specification waiting for approval", tab: "spec" };
      case "changes_requested": return { label: "Address specification feedback", tab: "spec" };
      default: return project.spec.requirementCount === 0
        ? { label: "Write the requirements", tab: "spec" }
        : { label: "Submit the specification", tab: "spec" };
    }
  }
  if (drafting("sdlc_docs")) return { label: "AI is writing the SRD and SLD", tab: "docs" };
  const docs = Object.values(project.documents);
  if (docs.some((doc) => doc.status === "in_review")) return { label: "SRD/SLD waiting for approval", tab: "docs" };
  if (docs.some((doc) => doc.status === "changes_requested")) return { label: "Address SRD/SLD feedback", tab: "docs" };
  if (!docs.some((doc) => doc.hasDraft)) return { label: "Generate the SRD and SLD", tab: "docs" };
  if (docs.some((doc) => doc.approvedVersion === 0)) return { label: "Review and submit the SRD and SLD", tab: "docs" };
  // Design is optional (not every project has a UI), so it only asks for attention once started.
  if (drafting("design_brief")) return { label: "AI is writing the design brief", tab: "design" };
  if (project.design?.status === "in_review") return { label: "Design waiting for approval", tab: "design" };
  if (project.design?.status === "changes_requested") return { label: "Address design feedback", tab: "design" };
  if (drafting("decisions")) return { label: "AI is recording architecture decisions", tab: "decisions" };
  if (project.decisions?.status === "in_review") return { label: "Decisions waiting for approval", tab: "decisions" };
  if (project.decisions?.status === "changes_requested") return { label: "Address decision feedback", tab: "decisions" };
  if (!project.decisions || project.decisions.baselineVersion === 0) return { label: project.decisions?.drafts ? "Review and submit the decisions" : "Record architecture decisions", tab: "decisions" };
  if (drafting("test_plan")) return { label: "AI is writing the test plan", tab: "tests" };
  if (project.tests?.status === "in_review") return { label: "Test plan waiting for approval", tab: "tests" };
  if (!project.tests || project.tests.baselineVersion === 0) return { label: project.tests?.testCaseCount ? "Review and submit the test plan" : "Generate the test plan", tab: "tests" };
  if (project.tests.failing > 0) return { label: `${project.tests.failing} requirement${project.tests.failing === 1 ? "" : "s"} failing tests`, tab: "tests" };
  if (project.security && project.security.blocking > 0) return { label: `${project.security.blocking} critical/high security finding${project.security.blocking === 1 ? "" : "s"}`, tab: "security" };
  if (project.security && project.security.awaitingVerification > 0) return { label: `Verify ${project.security.awaitingVerification} security fix${project.security.awaitingVerification === 1 ? "" : "es"}`, tab: "security" };
  if (project.release?.status === "in_review") return { label: `Release ${project.release.version} waiting for sign-off`, tab: "release" };
  if (project.release?.status === "approved") return { label: `Released ${project.release.version}`, tab: "release" };
  if (project.release?.status === "rejected") return { label: `Release ${project.release.version} rejected`, tab: "release" };
  return { label: "Run the delivery workflow", tab: "workflow" };
}

function DocBadges({ project }: { project: FactoryCommandCenterProject }) {
  return (
    <div className="flex items-center gap-1.5">
      {(["srd", "sld"] as const).map((kind) => {
        const doc = project.documents[kind];
        const status = doc.approvedVersion > 0 && doc.status === "approved" ? "approved" : doc.status === "in_review" ? "pending_approval" : doc.status === "changes_requested" ? "revision_requested" : doc.hasDraft ? "draft" : "backlog";
        return <StatusBadge key={kind} status={status} label={kind.toUpperCase()} />;
      })}
    </div>
  );
}

function Stat({ label, value, icon: Icon, tone }: { label: string; value: number; icon: typeof Factory; tone?: "attention" }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        {label}
        <Icon className={cn("h-4 w-4", tone === "attention" && value > 0 && "text-primary")} />
      </div>
      <p className="mt-2 text-2xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}

/** Command Center: the Factory's home — every project's delivery state and what needs a person. */
export function FactoryCommandCenter() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => { setBreadcrumbs([{ label: "Command Center" }]); }, [setBreadcrumbs]);

  const load = useCallback(async () => {
    if (!selectedCompanyId) return;
    setRefreshing(true);
    try {
      setOverview(await factoryProjectsApi.commandCenter(selectedCompanyId));
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load the Command Center.");
    } finally {
      setRefreshing(false);
    }
  }, [selectedCompanyId]);

  useEffect(() => {
    setOverview(null);
    void load();
  }, [load]);

  const projects = overview?.projects ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Factory className="h-5 w-5 text-primary" />
            <h1 className="text-lg font-semibold">Command Center</h1>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">Every project's path from brief to AI-drafted, approved specification, SRD and SLD, and on to its delivery workflow.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void load()} disabled={refreshing}><RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", refreshing && "animate-spin")} />Refresh</Button>
          <Button size="sm" variant="outline" asChild><Link to="/workflows"><Workflow className="mr-1.5 h-3.5 w-3.5" />Workflow templates</Link></Button>
        </div>
      </div>

      {error ? <p className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive" role="alert">{error}</p> : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Active projects" value={projects.length} icon={FolderKanban} />
        <Stat label="Ready for hand-off" value={projects.filter((project) => project.spec.baselineVersion > 0 && Object.values(project.documents).every((doc) => doc.approvedVersion > 0)).length} icon={ShieldCheck} />
        <Stat label="Workflow runs in progress" value={overview?.liveRuns.length ?? 0} icon={Workflow} />
        <Stat label="Waiting for a decision" value={overview?.pendingApprovals.length ?? 0} icon={ShieldCheck} tone="attention" />
      </div>

      <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
        <section className="min-w-0 flex-1 overflow-hidden rounded-xl border border-border bg-card" aria-label="Projects">
          <div className="border-b border-border px-4 py-3">
            <p className="text-sm font-semibold">Projects</p>
          </div>
          {overview === null && !error ? (
            <p className="p-4 text-sm text-muted-foreground" role="status">Loading…</p>
          ) : projects.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm font-medium">No active projects</p>
              <p className="mt-1 text-sm text-muted-foreground">Create a project, then start its intake here.</p>
              <Button className="mt-4" size="sm" asChild><Link to="/projects">Go to projects</Link></Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr className="border-b border-border">
                    <th className="px-4 py-2 font-medium">Project</th>
                    <th className="px-4 py-2 font-medium">Intake</th>
                    <th className="px-4 py-2 font-medium">Specification</th>
                    <th className="px-4 py-2 font-medium">SDLC docs</th>
                    <th className="px-4 py-2 font-medium">Tests</th>
                    <th className="px-4 py-2 font-medium">Next step</th>
                  </tr>
                </thead>
                <tbody>
                  {projects.map((project) => {
                    const step = nextStep(project);
                    const { answered, required } = project.intake.progress;
                    const badge = SPEC_BADGE[project.spec.status];
                    return (
                      <tr key={project.id} className="factory-row border-b border-border last:border-b-0">
                        <td className="px-4 py-3 font-medium">
                          <Link to={`/factory/projects/${project.id}`} className="hover:underline">{project.name}</Link>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <StatusBadge
                              status={project.intake.status === "submitted" ? "done" : project.intake.status === "draft" ? "draft" : "backlog"}
                              label={project.intake.status.replace("_", " ")}
                            />
                            <span className="text-xs tabular-nums text-muted-foreground">{answered}/{required}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <StatusBadge status={badge.status} label={badge.label} />
                            <span className="text-xs tabular-nums text-muted-foreground">
                              {project.spec.requirementCount} req{project.spec.baselineVersion > 0 ? ` · v${project.spec.baselineVersion}` : ""}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <DocBadges project={project} />
                          {project.decisions && project.decisions.inForce > 0 ? (
                            <span className="mt-1 block text-xs tabular-nums text-muted-foreground">{project.decisions.inForce} ADR{project.decisions.inForce === 1 ? "" : "s"} in force</span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          {project.tests ? (
                            <span className="text-xs tabular-nums text-muted-foreground">
                              {project.tests.testCaseCount} TC · {project.tests.coveragePercent}% covered · {project.tests.passPercent}% passing
                              {project.tests.failing > 0 ? <span className="ml-1 text-destructive">· {project.tests.failing} failing</span> : null}
                            </span>
                          ) : <span className="text-xs text-muted-foreground">—</span>}
                          {project.design ? (
                            <span className="mt-1 block text-xs tabular-nums text-muted-foreground">
                              Design: {project.design.approvedVersion > 0 ? `approved v${project.design.approvedVersion}` : STATUS_BADGE_LABEL[project.design.status]} · {project.design.artifactCount} artifact{project.design.artifactCount === 1 ? "" : "s"}{project.design.pendingArtifacts > 0 ? ` · ${project.design.pendingArtifacts} unapproved` : ""}
                            </span>
                          ) : null}
                          {project.security && project.security.unresolved > 0 ? (
                            <span className={cn("mt-1 block text-xs tabular-nums", project.security.blocking > 0 ? "text-destructive" : "text-muted-foreground")}>
                              Security: {project.security.unresolved} open{project.security.blocking > 0 ? ` · ${project.security.blocking} critical/high` : ""}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          <Link to={`/factory/projects/${project.id}${step.tab === "intake" ? "" : `?tab=${step.tab}`}`} className="inline-flex items-center gap-1 text-primary hover:underline">
                            {step.label}<ArrowRight className="h-3.5 w-3.5" />
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <aside className="flex flex-col gap-4 xl:w-80 xl:shrink-0">
          <section className="rounded-xl border border-border bg-card" aria-label="Waiting for a decision">
            <div className="border-b border-border px-4 py-3"><p className="text-sm font-semibold">Waiting for a decision</p></div>
            {(overview?.pendingApprovals.length ?? 0) === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">Nothing is waiting on people.</p>
            ) : (
              <ul className="divide-y divide-border">
                {overview!.pendingApprovals.map((approval) => (
                  <li key={approval.id} className="px-4 py-3">
                    <Link to={`/approvals/${approval.id}`} className="block text-sm font-medium hover:underline">{approval.title ?? "Approval"}</Link>
                    <p className="mt-0.5 text-xs text-muted-foreground">{approval.kind === "specification" ? "Intake and specification sign-off" : approval.kind === "document" ? "SRD / SLD sign-off" : approval.kind === "test_plan" ? "Test plan sign-off" : approval.kind === "decisions" ? "Architecture decisions sign-off" : approval.kind === "security_risk" ? "Security risk acceptance" : approval.kind === "design" ? "Design brief and artifacts sign-off" : approval.kind === "release" ? "Release sign-off" : "Workflow approval step"} · {new Date(approval.createdAt).toLocaleString()}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="rounded-xl border border-border bg-card" aria-label="Workflow runs in progress">
            <div className="border-b border-border px-4 py-3"><p className="text-sm font-semibold">Workflow runs in progress</p></div>
            {(overview?.liveRuns.length ?? 0) === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">No runs in progress.</p>
            ) : (
              <ul className="divide-y divide-border">
                {overview!.liveRuns.map((run) => (
                  <li key={run.id} className="flex items-center justify-between gap-2 px-4 py-3">
                    <span className="min-w-0">
                      <Link to={run.projectId ? `/factory/projects/${run.projectId}/workflows/${run.workflowId}` : "/workflows"} className="block truncate text-sm font-medium hover:underline">{run.workflowName}</Link>
                      <span className="text-xs text-muted-foreground">Started {new Date(run.startedAt).toLocaleString()}</span>
                    </span>
                    <StatusBadge {...factoryRunStatusBadge(run.status)} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
