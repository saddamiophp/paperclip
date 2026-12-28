import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronRight, FlaskConical, GitBranch, Palette, Rocket, ShieldAlert } from "lucide-react";
import { Link, useParams, useSearchParams } from "@/lib/router";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCompany } from "../context/CompanyContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import {
  factoryProjectsApi,
  type FactoryDecisions,
  type FactoryDesign,
  type FactoryRelease,
  type FactoryGenerationJobs,
  type FactorySecurity,
  type FactoryProjectDocument,
  type FactorySpec,
  type FactoryTests,
} from "../api/factory-projects";
import { cn } from "../lib/utils";
import { FactoryIdeaFlow } from "../components/factory-project/FactoryIdeaFlow";
import { FactoryAiDraftCard } from "../components/factory-project/FactoryAiDraftCard";
import { FactoryTestsPanel } from "../components/factory-project/FactoryTestsPanel";
import { FactoryDecisionsPanel } from "../components/factory-project/FactoryDecisionsPanel";
import { FactorySecurityPanel } from "../components/factory-project/FactorySecurityPanel";
import { FactoryDesignPanel } from "../components/factory-project/FactoryDesignPanel";
import { FactoryReleasePanel } from "../components/factory-project/FactoryReleasePanel";

/** The Workflow Automation Manager runs delivery, so there is no hand-built workflow tab here. */
type Tab = "tests" | "security" | "release" | "design" | "decisions";
const TABS: readonly Tab[] = ["tests", "security", "release", "design", "decisions"];
const POLL_MS = 5_000;

/**
 * The records agents keep while they deliver: tests, security findings,
 * release sign-off, and the optional design and decisions. Each can still be
 * drafted on demand by choosing an agent.
 */
function FactoryProjectRecords({ companyId, projectId, tab, onTab }: { companyId: string; projectId: string; tab: Tab; onTab: (tab: Tab) => void }) {
  const [spec, setSpec] = useState<FactorySpec | null>(null);
  const [documents, setDocuments] = useState<FactoryProjectDocument[] | null>(null);
  const [tests, setTests] = useState<FactoryTests | null>(null);
  const [decisions, setDecisions] = useState<FactoryDecisions | null>(null);
  const [security, setSecurity] = useState<FactorySecurity | null>(null);
  const [design, setDesign] = useState<FactoryDesign | null>(null);
  const [release, setRelease] = useState<FactoryRelease | null>(null);
  const [jobs, setJobs] = useState<FactoryGenerationJobs | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      // Generation first: reading it imports any finished draft before the rest is read.
      const nextJobs = await factoryProjectsApi.generation(companyId, projectId);
      const [nextSpec, nextDocuments, nextTests, nextDecisions, nextSecurity, nextDesign, nextRelease] = await Promise.all([
        factoryProjectsApi.getSpec(companyId, projectId),
        factoryProjectsApi.documents(companyId, projectId),
        factoryProjectsApi.tests(companyId, projectId),
        factoryProjectsApi.decisions(companyId, projectId),
        factoryProjectsApi.security(companyId, projectId),
        factoryProjectsApi.design(companyId, projectId),
        factoryProjectsApi.release(companyId, projectId),
      ]);
      setJobs(nextJobs);
      setSpec(nextSpec);
      setDocuments(nextDocuments);
      setTests(nextTests);
      setDecisions(nextDecisions);
      setSecurity(nextSecurity);
      setDesign(nextDesign);
      setRelease(nextRelease);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load the project records.");
    }
  }, [companyId, projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const drafting = Boolean(jobs && Object.values(jobs).some((job) => job?.status === "running"));
  const anyInReview = tests?.plan.status === "in_review" || decisions?.log.status === "in_review" || design?.brief.status === "in_review" || Boolean(release?.releases.some((entry) => entry.status === "in_review")) || Boolean(security?.findings.some((finding) => finding.status === "risk_review"));
  useEffect(() => {
    if (!drafting && !anyInReview) return;
    const timer = window.setInterval(() => void load(), drafting ? POLL_MS : POLL_MS * 3);
    return () => window.clearInterval(timer);
  }, [drafting, anyInReview, load]);

  if (error) return <p className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive" role="alert">{error}</p>;
  if (!spec || !documents || !tests || !decisions || !security || !design || !release || !jobs) {
    return <p className="text-sm text-muted-foreground" role="status">Loading records…</p>;
  }

  const specApproved = spec.baselineVersion > 0;
  const designApproved = documents.some((document) => (document.kind === "sld" || document.kind === "srd") && document.approvedVersion > 0);
  const needsSrd = "Approve the SRD first.";
  return (
    <Tabs value={tab} onValueChange={(value) => onTab(value as Tab)}>
      <TabsList variant="line">
        <TabsTrigger value="tests"><FlaskConical className="mr-1.5 h-3.5 w-3.5" />Tests ({tests.testCases.length})</TabsTrigger>
        <TabsTrigger value="security">
          <ShieldAlert className={cn("mr-1.5 h-3.5 w-3.5", security.summary.blocking > 0 && "text-destructive")} />Security ({security.summary.unresolved})
        </TabsTrigger>
        <TabsTrigger value="release"><Rocket className="mr-1.5 h-3.5 w-3.5" />Release</TabsTrigger>
        <TabsTrigger value="design"><Palette className="mr-1.5 h-3.5 w-3.5" />Design ({design.artifacts.length}) · optional</TabsTrigger>
        <TabsTrigger value="decisions"><GitBranch className="mr-1.5 h-3.5 w-3.5" />Decisions ({decisions.summary.inForce + decisions.summary.drafts}) · optional</TabsTrigger>
      </TabsList>
      <TabsContent value="design" className="mt-4 space-y-4">
        <FactoryAiDraftCard
          title="Write the design brief with AI (optional)"
          description="A designer agent turns the approved requirements into a design brief: personas, journeys, screens, states, accessibility and visual direction. Link wireframes and mockups below; the brief and artifacts are approved together."
          job={jobs.design_brief}
          withBrief={false}
          hasDraft={design.brief.body.trim().length > 0}
          disabledReason={!specApproved ? needsSrd : design.brief.status === "in_review" ? "The design is in review; wait for the decision before drafting again." : null}
          onGenerate={async (request) => {
            await factoryProjectsApi.generateDesignBrief(companyId, projectId, { ...(request.agentId ? { agentId: request.agentId } : {}), feedback: request.feedback });
            await load();
          }}
        />
        <FactoryDesignPanel companyId={companyId} projectId={projectId} data={design} onChange={setDesign} />
      </TabsContent>
      <TabsContent value="decisions" className="mt-4 space-y-4">
        <FactoryAiDraftCard
          title="Record architecture decisions with AI (optional)"
          description="An architect agent turns the approved solution design into architecture decision records: context, decision, consequences and the alternatives it rejected. Approved decisions are handed to every delivery agent."
          job={jobs.decisions}
          withBrief={false}
          hasDraft={decisions.summary.drafts > 0}
          disabledReason={!specApproved || !designApproved ? needsSrd : decisions.log.status === "in_review" ? "The decisions are in review; wait for the decision before drafting again." : null}
          onGenerate={async (request) => {
            await factoryProjectsApi.generateDecisions(companyId, projectId, { ...(request.agentId ? { agentId: request.agentId } : {}), feedback: request.feedback });
            await load();
          }}
        />
        <FactoryDecisionsPanel companyId={companyId} projectId={projectId} data={decisions} onChange={load} />
      </TabsContent>
      <TabsContent value="tests" className="mt-4 space-y-4">
        <FactoryAiDraftCard
          title="Write the test plan with AI"
          description="Starts on its own when you approve the SRD: the QA agent writes test cases for every requirement and acceptance criterion, and reports results as delivery runs. You review coverage and results with the production release."
          job={jobs.test_plan}
          withBrief={false}
          hasDraft={tests.testCases.length > 0}
          disabledReason={!specApproved ? needsSrd : tests.plan.status === "in_review" ? "The test plan is in review; wait for the decision before drafting again." : null}
          onGenerate={async (request) => {
            await factoryProjectsApi.generateTestPlan(companyId, projectId, { ...(request.agentId ? { agentId: request.agentId } : {}), feedback: request.feedback });
            await load();
          }}
        />
        <FactoryTestsPanel companyId={companyId} projectId={projectId} tests={tests} onChange={load} />
      </TabsContent>
      <TabsContent value="security" className="mt-4 space-y-4">
        <FactoryAiDraftCard
          title="Run a security review with AI"
          description="Starts on its own when you approve the SRD: an agent threat-models the solution design and reports concrete findings. Delivery agents also report findings and fixes from their tasks. Critical and high findings block the release."
          job={jobs.security_review}
          withBrief={false}
          hasDraft={security.findings.length > 0}
          disabledReason={!specApproved || !designApproved ? needsSrd : null}
          onGenerate={async (request) => {
            await factoryProjectsApi.startSecurityReview(companyId, projectId, { ...(request.agentId ? { agentId: request.agentId } : {}), feedback: request.feedback });
            await load();
          }}
        />
        <FactorySecurityPanel companyId={companyId} projectId={projectId} data={security} onChange={load} />
      </TabsContent>
      <TabsContent value="release" className="mt-4">
        <FactoryReleasePanel companyId={companyId} projectId={projectId} data={release} onChange={setRelease} />
      </TabsContent>
    </Tabs>
  );
}

/** One project's Factory workspace: idea to delivery, with the delivery records below. */
export function FactoryProject() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab") as Tab | null;
  const tab: Tab = requestedTab && TABS.includes(requestedTab) ? requestedTab : "tests";
  const [showRecords, setShowRecords] = useState(Boolean(requestedTab && TABS.includes(requestedTab)));
  const [projectName, setProjectName] = useState("Project");

  useEffect(() => {
    setBreadcrumbs([{ label: "Command Center", href: "/factory" }, { label: projectName }]);
  }, [setBreadcrumbs, projectName]);

  if (!selectedCompanyId || !projectId) return <p className="text-sm text-muted-foreground" role="status">Loading project…</p>;

  const selectTab = (value: Tab) => setSearchParams({ tab: value }, { replace: true });
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <div>
        <Link to="/factory" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" />Command Center</Link>
        <h1 className="mt-2 text-lg font-semibold">{projectName}</h1>
        <p className="text-sm text-muted-foreground">Describe the idea, answer a few questions and approve one SRD. The agents plan, build, test and deploy the rest.</p>
      </div>
      <FactoryIdeaFlow companyId={selectedCompanyId} projectId={projectId} onProjectName={setProjectName} />
      <section className="flex flex-col gap-3">
        <button
          type="button"
          onClick={() => setShowRecords((open) => !open)}
          aria-expanded={showRecords}
          className="inline-flex items-center gap-1.5 self-start text-sm font-medium text-muted-foreground hover:text-foreground"
        >
          {showRecords ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          Delivery records
          <span className="text-xs font-normal">optional: tests, security and release, kept by the agents as they deliver</span>
        </button>
        {showRecords ? <FactoryProjectRecords companyId={selectedCompanyId} projectId={projectId} tab={tab} onTab={selectTab} /> : null}
      </section>
    </div>
  );
}
