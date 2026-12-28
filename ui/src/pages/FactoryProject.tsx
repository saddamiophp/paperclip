import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Check, ClipboardList, FileText, FlaskConical, GitBranch, ListChecks, Palette, Rocket, ShieldAlert, Workflow } from "lucide-react";
import { Link, useParams, useSearchParams } from "@/lib/router";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCompany } from "../context/CompanyContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { agentsApi } from "../api/agents";
import {
  factoryProjectsApi,
  type FactoryDecisions,
  type FactoryDesign,
  type FactoryRelease,
  type FactoryGenerationJobs,
  type FactorySecurity,
  type FactoryIntake,
  type FactoryProjectDocument,
  type FactorySpec,
  type FactoryTests,
} from "../api/factory-projects";
import { cn } from "../lib/utils";
import { FactoryIntakeForm } from "../components/factory-project/FactoryIntakeForm";
import { FactorySpecificationPanel } from "../components/factory-project/FactorySpecificationPanel";
import { FactoryAiDraftCard } from "../components/factory-project/FactoryAiDraftCard";
import { FactoryDocumentsPanel } from "../components/factory-project/FactoryDocumentsPanel";
import { FactoryProjectWorkflowPanel } from "../components/factory-project/FactoryProjectWorkflowPanel";
import { FactoryTestsPanel } from "../components/factory-project/FactoryTestsPanel";
import { FactoryDecisionsPanel } from "../components/factory-project/FactoryDecisionsPanel";
import { FactorySecurityPanel } from "../components/factory-project/FactorySecurityPanel";
import { FactoryDesignPanel } from "../components/factory-project/FactoryDesignPanel";
import { FactoryReleasePanel } from "../components/factory-project/FactoryReleasePanel";

type Tab = "intake" | "spec" | "docs" | "design" | "decisions" | "tests" | "security" | "workflow" | "release";
const TABS: readonly Tab[] = ["intake", "spec", "docs", "design", "decisions", "tests", "security", "workflow", "release"];
const POLL_MS = 5_000;

interface Stage {
  tab: Tab;
  label: string;
  hint: string;
  done: boolean;
}

/** Where the project is in the pipeline: brief → approved spec → approved SRD/SLD → decisions → tests → workflow. */
function PipelineStepper({ stages, active, onSelect }: { stages: Stage[]; active: Tab; onSelect: (tab: Tab) => void }) {
  const current = stages.findIndex((stage) => !stage.done);
  return (
    <ol className="factory-pipeline grid gap-2 sm:grid-cols-4 lg:grid-cols-8" aria-label="Project pipeline">
      {stages.map((stage, index) => {
        const state = stage.done ? "done" : index === current ? "current" : "upcoming";
        return (
          <li key={stage.tab}>
            <button
              type="button"
              onClick={() => onSelect(stage.tab)}
              data-state={state}
              aria-current={stage.tab === active ? "step" : undefined}
              className={cn(
                "factory-pipeline-step flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left",
                stage.tab === active ? "border-primary bg-primary/5" : "border-border bg-card hover:border-primary/40",
              )}
            >
              <span className="factory-pipeline-dot flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold">
                {stage.done ? <Check className="h-3.5 w-3.5" /> : index + 1}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-xs font-semibold">{stage.label}</span>
                <span className="block truncate text-(length:--text-micro) text-muted-foreground">{stage.hint}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** One project's Factory workspace: AI-drafted intake and specification, SRD/SLD review, and its delivery workflow. */
export function FactoryProject() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab") as Tab | null;
  const tab: Tab = requestedTab && TABS.includes(requestedTab) ? requestedTab : "intake";
  const [intake, setIntake] = useState<FactoryIntake | null>(null);
  const [spec, setSpec] = useState<FactorySpec | null>(null);
  const [documents, setDocuments] = useState<FactoryProjectDocument[] | null>(null);
  const [tests, setTests] = useState<FactoryTests | null>(null);
  const [decisions, setDecisions] = useState<FactoryDecisions | null>(null);
  const [security, setSecurity] = useState<FactorySecurity | null>(null);
  const [design, setDesign] = useState<FactoryDesign | null>(null);
  const [release, setRelease] = useState<FactoryRelease | null>(null);
  const [jobs, setJobs] = useState<FactoryGenerationJobs | null>(null);
  const [agents, setAgents] = useState<Array<{ id: string; name: string; status: string }>>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!selectedCompanyId || !projectId) return;
    try {
      // Generation first: reading it imports any finished draft before the rest is read.
      const nextJobs = await factoryProjectsApi.generation(selectedCompanyId, projectId);
      const [nextIntake, nextSpec, nextDocuments, nextTests, nextDecisions, nextSecurity, nextDesign, nextRelease] = await Promise.all([
        factoryProjectsApi.getIntake(selectedCompanyId, projectId),
        factoryProjectsApi.getSpec(selectedCompanyId, projectId),
        factoryProjectsApi.documents(selectedCompanyId, projectId),
        factoryProjectsApi.tests(selectedCompanyId, projectId),
        factoryProjectsApi.decisions(selectedCompanyId, projectId),
        factoryProjectsApi.security(selectedCompanyId, projectId),
        factoryProjectsApi.design(selectedCompanyId, projectId),
        factoryProjectsApi.release(selectedCompanyId, projectId),
      ]);
      setJobs(nextJobs);
      setIntake(nextIntake);
      setSpec(nextSpec);
      setDocuments(nextDocuments);
      setTests(nextTests);
      setDecisions(nextDecisions);
      setSecurity(nextSecurity);
      setDesign(nextDesign);
      setRelease(nextRelease);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load this project.");
    }
  }, [selectedCompanyId, projectId]);

  useEffect(() => {
    setIntake(null);
    setSpec(null);
    setDocuments(null);
    setTests(null);
    setDecisions(null);
    setSecurity(null);
    setDesign(null);
    setRelease(null);
    setJobs(null);
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedCompanyId) return;
    agentsApi.list(selectedCompanyId)
      .then((list) => { if (!cancelled) setAgents(list.map((agent) => ({ id: agent.id, name: agent.name, status: agent.status }))); })
      .catch(() => { if (!cancelled) setAgents([]); });
    return () => { cancelled = true; };
  }, [selectedCompanyId]);

  // While an agent is drafting, poll so its result appears without a reload.
  const drafting = Boolean(jobs && Object.values(jobs).some((job) => job?.status === "running"));
  const anyInReview = spec?.status === "in_review" || tests?.plan.status === "in_review" || decisions?.log.status === "in_review" || design?.brief.status === "in_review" || Boolean(release?.releases.some((entry) => entry.status === "in_review")) || Boolean(security?.findings.some((finding) => finding.status === "risk_review")) || Boolean(documents?.some((document) => document.status === "in_review"));
  useEffect(() => {
    if (!drafting && !anyInReview) return;
    const timer = window.setInterval(() => {
      void load();
    }, drafting ? POLL_MS : POLL_MS * 3);
    return () => window.clearInterval(timer);
  }, [drafting, anyInReview, load]);

  const projectName = intake?.project.name ?? "Project";
  useEffect(() => {
    setBreadcrumbs([{ label: "Command Center", href: "/factory" }, { label: projectName }]);
  }, [setBreadcrumbs, projectName]);

  if (error) {
    return (
      <div className="space-y-3">
        <Link to="/factory" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" />Command Center</Link>
        <p className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive" role="alert">{error}</p>
      </div>
    );
  }

  if (!selectedCompanyId || !intake || !spec || !documents || !tests || !decisions || !security || !design || !release || !jobs) {
    return <p className="text-sm text-muted-foreground" role="status">Loading project…</p>;
  }

  const specApproved = spec.baselineVersion > 0;
  const docsApproved = documents.every((document) => document.approvedVersion > 0);
  const hasIntakeDraft = Object.keys(intake.answers).length > 0 || spec.requirements.length > 0;
  const hasDocDraft = documents.some((document) => document.body.trim().length > 0);
  const stages: Stage[] = [
    { tab: "intake", label: "Brief & intake", hint: intake.status === "submitted" ? "Intake submitted" : hasIntakeDraft ? "Review the AI draft" : "Write the brief", done: intake.status === "submitted" },
    { tab: "spec", label: "Specification", hint: specApproved ? `Approved v${spec.baselineVersion}` : spec.status === "in_review" ? "In review" : `${spec.requirements.length} requirements`, done: specApproved },
    { tab: "docs", label: "SRD & SLD", hint: docsApproved ? "Both approved" : hasDocDraft ? "Review the drafts" : specApproved ? "Ready to generate" : "After spec approval", done: docsApproved },
    {
      tab: "design",
      label: "Design",
      hint: design.brief.approvedVersion > 0 ? `Approved v${design.brief.approvedVersion} · ${design.artifacts.length} artifacts` : design.brief.status === "in_review" ? "In review" : design.brief.body.trim() ? "Review the brief" : specApproved ? "Ready to generate" : "After spec approval",
      done: design.brief.approvedVersion > 0 && design.brief.status === "approved",
    },
    {
      tab: "decisions",
      label: "Decisions",
      hint: decisions.log.baselineVersion > 0 ? `${decisions.summary.inForce} in force` : decisions.decisions.length > 0 ? `${decisions.decisions.length} drafted` : docsApproved ? "Ready to generate" : "After SLD approval",
      done: decisions.log.baselineVersion > 0 && decisions.log.status === "approved",
    },
    {
      tab: "tests",
      label: "Test plan",
      hint: tests.plan.baselineVersion > 0 ? `Coverage ${tests.traceability.summary.coveragePercent}% · passing ${tests.traceability.summary.passPercent}%` : tests.testCases.length > 0 ? `${tests.testCases.length} test cases` : specApproved ? "Ready to generate" : "After spec approval",
      done: tests.plan.baselineVersion > 0,
    },
    { tab: "workflow", label: "Delivery workflow", hint: docsApproved ? "Hand off to agents" : "After document approval", done: release.releases.some((entry) => entry.status === "approved") },
    {
      tab: "release",
      label: "Release",
      hint: release.releases[0]?.status === "approved" ? `Signed off ${release.releases[0].version}` : release.releases[0]?.status === "in_review" ? `${release.releases[0].version} awaiting sign-off` : release.readiness.ready ? "Ready for sign-off" : `${release.readiness.checks.filter((check) => check.level === "required" && !check.passed).length} checks failing`,
      done: release.releases[0]?.status === "approved",
    },
  ];
  const selectTab = (value: Tab) => setSearchParams(value === "intake" ? {} : { tab: value }, { replace: true });

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <div>
        <Link to="/factory" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" />Command Center</Link>
        <h1 className="mt-2 text-lg font-semibold">{intake.project.name}</h1>
        <p className="text-sm text-muted-foreground">AI drafts the intake, specification and SDLC documents; people review and approve each one before the agents start building.</p>
      </div>
      <PipelineStepper stages={stages} active={tab} onSelect={selectTab} />
      <Tabs value={tab} onValueChange={(value) => selectTab(value as Tab)}>
        <TabsList variant="line">
          <TabsTrigger value="intake"><ClipboardList className="mr-1.5 h-3.5 w-3.5" />Intake</TabsTrigger>
          <TabsTrigger value="spec"><ListChecks className="mr-1.5 h-3.5 w-3.5" />Specification ({spec.requirements.length})</TabsTrigger>
          <TabsTrigger value="docs"><FileText className="mr-1.5 h-3.5 w-3.5" />SRD &amp; SLD</TabsTrigger>
          <TabsTrigger value="design"><Palette className="mr-1.5 h-3.5 w-3.5" />Design ({design.artifacts.length})</TabsTrigger>
          <TabsTrigger value="decisions"><GitBranch className="mr-1.5 h-3.5 w-3.5" />Decisions ({decisions.summary.inForce + decisions.summary.drafts})</TabsTrigger>
          <TabsTrigger value="tests"><FlaskConical className="mr-1.5 h-3.5 w-3.5" />Tests ({tests.testCases.length})</TabsTrigger>
          <TabsTrigger value="security">
            <ShieldAlert className={cn("mr-1.5 h-3.5 w-3.5", security.summary.blocking > 0 && "text-destructive")} />Security ({security.summary.unresolved})
          </TabsTrigger>
          <TabsTrigger value="workflow"><Workflow className="mr-1.5 h-3.5 w-3.5" />Workflow</TabsTrigger>
          <TabsTrigger value="release"><Rocket className="mr-1.5 h-3.5 w-3.5" />Release</TabsTrigger>
        </TabsList>
        <TabsContent value="intake" className="mt-4 space-y-4">
          <FactoryAiDraftCard
            title="Draft the intake and specification with AI"
            description="Give an agent the client's brief. It answers the intake questionnaire and writes requirements with acceptance criteria; you review, edit, then submit both for approval."
            agents={agents}
            job={jobs.intake_spec}
            withBrief
            initialBrief={intake.brief}
            hasDraft={hasIntakeDraft}
            disabledReason={spec.status === "in_review" ? "The specification is in review; wait for the decision before drafting again." : null}
            onGenerate={async (request) => {
              await factoryProjectsApi.generateIntakeSpec(selectedCompanyId, projectId, { agentId: request.agentId, brief: request.brief ?? "", feedback: request.feedback });
              await load();
            }}
          />
          <FactoryIntakeForm key={`intake-${intake.updatedAt ?? "new"}`} companyId={selectedCompanyId} intake={intake} onChange={setIntake} />
        </TabsContent>
        <TabsContent value="spec" className="mt-4">
          {intake.status !== "submitted" ? (
            <p className="mb-3 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              Submit the intake first: the board approves the intake and the specification together.
            </p>
          ) : null}
          <FactorySpecificationPanel companyId={selectedCompanyId} projectId={projectId} spec={spec} onChange={load} />
        </TabsContent>
        <TabsContent value="docs" className="mt-4 space-y-4">
          <FactoryAiDraftCard
            title="Write the SRD and SLD with AI"
            description="An architect agent turns the approved intake and requirements into a Software Requirements Document and a Solution Level Design. Each is reviewed and approved separately."
            agents={agents}
            job={jobs.sdlc_docs}
            withBrief={false}
            hasDraft={hasDocDraft}
            disabledReason={!specApproved ? "Approve the specification first; the documents are written from the approved baseline." : documents.some((document) => document.status === "in_review") ? "A document is in review; wait for the decision before drafting again." : null}
            onGenerate={async (request) => {
              await factoryProjectsApi.generateSdlcDocs(selectedCompanyId, projectId, { agentId: request.agentId, feedback: request.feedback });
              await load();
            }}
          />
          <FactoryDocumentsPanel companyId={selectedCompanyId} projectId={projectId} documents={documents} onChange={setDocuments} />
        </TabsContent>
        <TabsContent value="design" className="mt-4 space-y-4">
          <FactoryAiDraftCard
            title="Write the design brief with AI"
            description="A designer agent turns the approved requirements into a design brief: personas, journeys, screens, states, accessibility and visual direction. Link wireframes and mockups below; the brief and artifacts are approved together."
            agents={agents}
            job={jobs.design_brief}
            withBrief={false}
            hasDraft={design.brief.body.trim().length > 0}
            disabledReason={!specApproved ? "Approve the specification first; the design is traced to its requirements." : design.brief.status === "in_review" ? "The design is in review; wait for the decision before drafting again." : null}
            onGenerate={async (request) => {
              await factoryProjectsApi.generateDesignBrief(selectedCompanyId, projectId, { agentId: request.agentId, feedback: request.feedback });
              await load();
            }}
          />
          <FactoryDesignPanel companyId={selectedCompanyId} projectId={projectId} data={design} onChange={setDesign} />
        </TabsContent>
        <TabsContent value="decisions" className="mt-4 space-y-4">
          <FactoryAiDraftCard
            title="Record architecture decisions with AI"
            description="An architect agent turns the approved SLD into architecture decision records: context, decision, consequences and the alternatives it rejected. Approved decisions are handed to every delivery agent."
            agents={agents}
            job={jobs.decisions}
            withBrief={false}
            hasDraft={decisions.summary.drafts > 0}
            disabledReason={!specApproved ? "Approve the specification first." : !documents.some((document) => document.kind === "sld" && document.approvedVersion > 0) ? "Approve the SLD first; decisions are drawn from its architecture." : decisions.log.status === "in_review" ? "The decisions are in review; wait for the decision before drafting again." : null}
            onGenerate={async (request) => {
              await factoryProjectsApi.generateDecisions(selectedCompanyId, projectId, { agentId: request.agentId, feedback: request.feedback });
              await load();
            }}
          />
          <FactoryDecisionsPanel companyId={selectedCompanyId} projectId={projectId} data={decisions} onChange={load} />
        </TabsContent>
        <TabsContent value="tests" className="mt-4 space-y-4">
          <FactoryAiDraftCard
            title="Write the test plan with AI"
            description="A QA agent writes test cases for every approved requirement and acceptance criterion, each linked to the REQ keys it proves. Review the coverage, then submit the plan for approval."
            agents={agents}
            job={jobs.test_plan}
            withBrief={false}
            hasDraft={tests.testCases.length > 0}
            disabledReason={!specApproved ? "Approve the specification first; tests are written against the approved requirements." : tests.plan.status === "in_review" ? "The test plan is in review; wait for the decision before drafting again." : null}
            onGenerate={async (request) => {
              await factoryProjectsApi.generateTestPlan(selectedCompanyId, projectId, { agentId: request.agentId, feedback: request.feedback });
              await load();
            }}
          />
          <FactoryTestsPanel companyId={selectedCompanyId} projectId={projectId} tests={tests} onChange={load} />
        </TabsContent>
        <TabsContent value="security" className="mt-4 space-y-4">
          <FactoryAiDraftCard
            title="Run a security review with AI"
            description="A security agent threat-models the approved SLD, SRD and architecture decisions and reports concrete findings. Delivery agents also report findings, and fixes, from their own tasks; people verify every fix."
            agents={agents}
            job={jobs.security_review}
            withBrief={false}
            hasDraft={security.findings.length > 0}
            disabledReason={!specApproved ? "Approve the specification first." : !documents.some((document) => document.kind === "sld" && document.approvedVersion > 0) ? "Approve the SLD first; the review threat-models its design." : null}
            onGenerate={async (request) => {
              await factoryProjectsApi.startSecurityReview(selectedCompanyId, projectId, { agentId: request.agentId, feedback: request.feedback });
              await load();
            }}
          />
          <FactorySecurityPanel companyId={selectedCompanyId} projectId={projectId} data={security} onChange={load} />
        </TabsContent>
        <TabsContent value="workflow" className="mt-4">
          <FactoryProjectWorkflowPanel key={`workflow-${docsApproved}`} companyId={selectedCompanyId} projectId={projectId} />
        </TabsContent>
        <TabsContent value="release" className="mt-4">
          <FactoryReleasePanel companyId={selectedCompanyId} projectId={projectId} data={release} onChange={setRelease} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
