import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Link, useParams } from "@/lib/router";
import { useCompany } from "../context/CompanyContext";
import { factoryProjectsApi } from "../api/factory-projects";
import { WorkflowDesigner } from "./WorkflowDesigner";

/** The workflow designer, opened on one project's delivery workflow. */
export function FactoryProjectWorkflow() {
  const { projectId = "", workflowId = "" } = useParams<{ projectId: string; workflowId: string }>();
  const { selectedCompanyId } = useCompany();
  const [projectName, setProjectName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setProjectName(null);
    if (!selectedCompanyId || !projectId) return;
    factoryProjectsApi.getIntake(selectedCompanyId, projectId)
      .then((intake) => { if (!cancelled) setProjectName(intake.project.name); })
      .catch((loadError) => { if (!cancelled) setError(loadError instanceof Error ? loadError.message : "Unable to load this project."); });
    return () => { cancelled = true; };
  }, [selectedCompanyId, projectId]);

  if (error) return <p className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive" role="alert">{error}</p>;
  if (!projectName) return <p className="text-sm text-muted-foreground" role="status">Loading workflow…</p>;
  return (
    <div className="flex flex-col gap-3">
      <Link to={`/factory/projects/${projectId}?tab=workflow`} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" />{projectName}
      </Link>
      <WorkflowDesigner project={{ id: projectId, name: projectName, workflowId }} />
    </div>
  );
}
