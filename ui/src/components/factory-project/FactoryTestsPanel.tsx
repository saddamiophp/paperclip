import { useState } from "react";
import { CircleAlert, ClipboardCheck, ExternalLink, Lock, Pencil, Plus, Send, Trash2, X } from "lucide-react";
import {
  FACTORY_TEST_OUTCOMES,
  FACTORY_TEST_TYPES,
  type CreateFactoryTestCaseInput,
  type FactoryTestOutcome,
  type FactoryTestType,
  type FactoryTraceStatus,
} from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "../../lib/utils";
import { StatusBadge } from "../StatusBadge";
import { factoryProjectsApi, type FactoryTestCase, type FactoryTests } from "../../api/factory-projects";

const PLAN_BADGE: Record<FactoryTests["plan"]["status"], { status: string; label: string }> = {
  draft: { status: "draft", label: "draft" },
  in_review: { status: "pending_approval", label: "in review" },
  approved: { status: "approved", label: "approved" },
  changes_requested: { status: "revision_requested", label: "changes requested" },
};

const TYPE_LABELS: Record<FactoryTestType, string> = {
  unit: "Unit", integration: "Integration", e2e: "End-to-end", manual: "Manual", performance: "Performance", security: "Security",
};

const TRACE_LABELS: Record<FactoryTraceStatus, string> = {
  uncovered: "No test", not_run: "Not run", failing: "Failing", partial: "Partly passing", passing: "Passing",
};

const OUTCOME_LABELS: Record<FactoryTestOutcome, string> = { passed: "Passed", failed: "Failed", blocked: "Blocked", skipped: "Skipped" };

const fieldClass = "w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm text-foreground";

function OutcomePill({ outcome }: { outcome: FactoryTestOutcome | null }) {
  return (
    <span className="factory-outcome rounded-full border px-2 py-0.5 text-xs" data-outcome={outcome ?? "none"}>
      {outcome ? OUTCOME_LABELS[outcome] : "Not run"}
    </span>
  );
}

function TestCaseForm({
  initial,
  requirementKeys,
  busy,
  onCancel,
  onSave,
}: {
  initial: CreateFactoryTestCaseInput;
  requirementKeys: Array<{ key: string; title: string }>;
  busy: boolean;
  onCancel: () => void;
  onSave: (input: CreateFactoryTestCaseInput) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const steps = draft.steps.length > 0 ? draft.steps : [""];
  const cleaned = { ...draft, title: draft.title.trim(), steps: steps.map((step) => step.trim()).filter(Boolean) };
  const toggleKey = (key: string) => setDraft({
    ...draft,
    requirementKeys: draft.requirementKeys.includes(key) ? draft.requirementKeys.filter((item) => item !== key) : [...draft.requirementKeys, key],
  });
  const valid = cleaned.title.length > 0 && cleaned.requirementKeys.length > 0;
  return (
    <form className="factory-reveal space-y-3 rounded-xl border border-primary/40 bg-card p-4" onSubmit={(event) => { event.preventDefault(); if (valid) onSave(cleaned); }}>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <label className="block space-y-1.5 text-xs text-muted-foreground">
          Title
          <Input autoFocus value={draft.title} maxLength={200} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="Manager approves an invoice" />
        </label>
        <label className="block space-y-1.5 text-xs text-muted-foreground">
          Type
          <select className={fieldClass} value={draft.type} onChange={(event) => setDraft({ ...draft, type: event.target.value as FactoryTestType })}>
            {FACTORY_TEST_TYPES.map((type) => <option key={type} value={type}>{TYPE_LABELS[type]}</option>)}
          </select>
        </label>
      </div>
      <fieldset className="space-y-1.5">
        <legend className="text-xs text-muted-foreground">Verifies requirements</legend>
        <div className="flex flex-wrap gap-1.5">
          {requirementKeys.map((requirement) => (
            <button
              key={requirement.key}
              type="button"
              role="checkbox"
              aria-checked={draft.requirementKeys.includes(requirement.key)}
              title={requirement.title}
              className="factory-chip rounded-full border px-2.5 py-1 font-mono text-xs"
              onClick={() => toggleKey(requirement.key)}
            >
              {requirement.key}
            </button>
          ))}
        </div>
      </fieldset>
      <label className="block space-y-1.5 text-xs text-muted-foreground">
        Preconditions
        <Textarea rows={2} value={draft.preconditions} maxLength={2000} onChange={(event) => setDraft({ ...draft, preconditions: event.target.value })} />
      </label>
      <fieldset className="space-y-2">
        <legend className="text-xs text-muted-foreground">Steps</legend>
        {steps.map((step, index) => (
          <div key={index} className="flex items-center gap-2">
            <span className="w-5 shrink-0 text-right text-xs text-muted-foreground">{index + 1}.</span>
            <Input aria-label={`Step ${index + 1}`} value={step} maxLength={1000} onChange={(event) => setDraft({ ...draft, steps: steps.map((value, at) => at === index ? event.target.value : value) })} />
            <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove step ${index + 1}`} disabled={steps.length === 1} onClick={() => setDraft({ ...draft, steps: steps.filter((_, at) => at !== index) })}>
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
        <Button type="button" size="sm" variant="ghost" disabled={steps.length >= 30} onClick={() => setDraft({ ...draft, steps: [...steps, ""] })}><Plus className="mr-1.5 h-3.5 w-3.5" />Add step</Button>
      </fieldset>
      <label className="block space-y-1.5 text-xs text-muted-foreground">
        Expected result
        <Textarea rows={2} value={draft.expectedResult} maxLength={2000} onChange={(event) => setDraft({ ...draft, expectedResult: event.target.value })} />
      </label>
      <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
        {cleaned.requirementKeys.length === 0 ? <span className="mr-auto text-xs text-muted-foreground">Pick at least one requirement.</span> : null}
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={busy || !valid}>{busy ? "Saving…" : "Save test case"}</Button>
      </div>
    </form>
  );
}

function RecordResultForm({ busy, onCancel, onSave }: { busy: boolean; onCancel: () => void; onSave: (outcome: FactoryTestOutcome, evidence: string) => void }) {
  const [outcome, setOutcome] = useState<FactoryTestOutcome>("passed");
  const [evidence, setEvidence] = useState("");
  return (
    <div className="factory-reveal mt-3 space-y-2 rounded-lg border border-border bg-muted/30 p-3">
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Outcome">
        {FACTORY_TEST_OUTCOMES.map((value) => (
          <button key={value} type="button" role="radio" aria-checked={outcome === value} className="factory-chip rounded-full border px-2.5 py-1 text-xs" onClick={() => setOutcome(value)}>
            {OUTCOME_LABELS[value]}
          </button>
        ))}
      </div>
      <Textarea rows={2} value={evidence} maxLength={5000} onChange={(event) => setEvidence(event.target.value)} placeholder="Evidence: build or CI link, screenshot location, notes…" />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="button" size="sm" disabled={busy} onClick={() => onSave(outcome, evidence.trim())}>{busy ? "Saving…" : "Record result"}</Button>
      </div>
    </div>
  );
}

function TestCaseCard({
  testCase,
  locked,
  recording,
  busy,
  onEdit,
  onDelete,
  onRecord,
  onRecordCancel,
  onRecordSave,
}: {
  testCase: FactoryTestCase;
  locked: boolean;
  recording: boolean;
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onRecord: () => void;
  onRecordCancel: () => void;
  onRecordSave: (outcome: FactoryTestOutcome, evidence: string) => void;
}) {
  return (
    <article className="factory-reveal rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-start gap-2">
        <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs font-medium">{testCase.key}</span>
        <h3 className="min-w-0 flex-1 text-sm font-semibold">{testCase.title}</h3>
        <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">{TYPE_LABELS[testCase.type]}</span>
        <OutcomePill outcome={testCase.latestResult?.outcome ?? null} />
        <span className="flex gap-1">
          <Button size="sm" variant="outline" onClick={onRecord} disabled={recording}><ClipboardCheck className="mr-1.5 h-3.5 w-3.5" />Result</Button>
          {!locked ? (
            <>
              <Button size="icon-sm" variant="ghost" aria-label={`Edit ${testCase.key}`} onClick={onEdit}><Pencil className="h-3.5 w-3.5" /></Button>
              <Button size="icon-sm" variant="ghost" aria-label={`Delete ${testCase.key}`} onClick={onDelete}><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button>
            </>
          ) : null}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {testCase.requirementKeys.map((key) => <span key={key} className="rounded-md border border-border px-1.5 py-0.5 font-mono text-(length:--text-micro) text-muted-foreground">{key}</span>)}
      </div>
      {testCase.steps.length > 0 || testCase.preconditions || testCase.expectedResult ? (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-xs text-muted-foreground">Steps and expected result</summary>
          {testCase.preconditions ? <p className="mt-2 text-xs text-muted-foreground">Preconditions: {testCase.preconditions}</p> : null}
          {testCase.steps.length > 0 ? <ol className="mt-2 list-decimal space-y-1 pl-5">{testCase.steps.map((step, index) => <li key={index}>{step}</li>)}</ol> : null}
          {testCase.expectedResult ? <p className="mt-2"><span className="text-xs text-muted-foreground">Expected:</span> {testCase.expectedResult}</p> : null}
        </details>
      ) : null}
      {testCase.latestResult?.evidence ? <p className="mt-2 text-xs text-muted-foreground">Latest evidence: {testCase.latestResult.evidence}</p> : null}
      {recording ? <RecordResultForm busy={busy} onCancel={onRecordCancel} onSave={onRecordSave} /> : null}
    </article>
  );
}

/** Test plan, its approval, requirement traceability and results. */
export function FactoryTestsPanel({
  companyId,
  projectId,
  tests,
  onChange,
}: {
  companyId: string;
  projectId: string;
  tests: FactoryTests;
  onChange: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [recording, setRecording] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const { plan, traceability, testCases } = tests;
  const locked = plan.status === "in_review";
  const badge = PLAN_BADGE[plan.status];
  const requirementOptions = traceability.rows.map((row) => ({ key: row.key, title: row.title }));

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await action();
      await onChange();
      setEditing(null);
      setRecording(null);
      setMessage({ tone: "ok", text: success });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Something went wrong." });
    } finally {
      setBusy(false);
    }
  }

  const { summary } = traceability;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold">Test plan</p>
            <StatusBadge status={badge.status} label={badge.label} />
            {plan.baselineVersion > 0 ? <span className="text-xs text-muted-foreground">Approved baseline v{plan.baselineVersion}</span> : null}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {locked ? "Waiting for a board decision. Test cases are locked until then."
              : !tests.specApproved ? "Tests trace to the draft requirements until the specification is approved."
              : "Delivery agents receive the approved test plan and report results back here."}
          </p>
        </div>
        {locked && plan.approvalId ? (
          <Button size="sm" variant="outline" asChild><Link to={`/approvals/${plan.approvalId}`}><Lock className="mr-1.5 h-3.5 w-3.5" />Open approval</Link></Button>
        ) : (
          <>
            <Button size="sm" variant="outline" onClick={() => { setEditing("new"); setMessage(null); }} disabled={busy || editing !== null || requirementOptions.length === 0}><Plus className="mr-1.5 h-3.5 w-3.5" />Add test case</Button>
            <Button size="sm" onClick={() => void run(() => factoryProjectsApi.submitTestPlan(companyId, projectId), "Submitted for approval. A board member decides in Approvals.")} disabled={busy || testCases.length === 0 || plan.status === "approved" || !tests.specApproved}>
              <Send className="mr-1.5 h-3.5 w-3.5" />Submit for approval
            </Button>
          </>
        )}
      </div>

      {plan.status === "changes_requested" ? (
        <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p className="font-medium">Changes requested</p>
          <p className="mt-1 text-muted-foreground">{plan.reviewNote || "The reviewer rejected this test plan. Update the test cases and submit again."}</p>
        </div>
      ) : null}
      {message ? <p role="status" className={cn("text-sm", message.tone === "error" ? "text-destructive" : "text-muted-foreground")}>{message.text}</p> : null}
      {tests.importWarnings.length > 0 ? (
        <details className="rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs">
          <summary className="flex cursor-pointer items-center gap-1.5"><CircleAlert className="h-3.5 w-3.5 text-amber-600" />Some reported test results could not be used</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{tests.importWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        </details>
      ) : null}

      <section className="rounded-xl border border-border bg-card" aria-label="Requirement traceability">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-border px-4 py-3">
          <p className="text-sm font-semibold">Traceability</p>
          <div className="flex flex-1 flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span>Coverage <strong className="tabular-nums text-foreground">{summary.coveragePercent}%</strong></span>
            <span>Passing <strong className="tabular-nums text-foreground">{summary.passPercent}%</strong></span>
            <span>Failing <strong className={cn("tabular-nums", summary.failing > 0 ? "text-destructive" : "text-foreground")}>{summary.failing}</strong></span>
          </div>
          <div className="factory-coverage-bar h-1.5 w-40 overflow-hidden rounded-full bg-muted" aria-hidden>
            <div className="factory-progress h-full rounded-full bg-(--status-task-done)" style={{ width: `${summary.passPercent}%` }} />
          </div>
        </div>
        {traceability.rows.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No requirements yet. Write or generate the specification first.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="px-4 py-2 font-medium">Requirement</th>
                  <th className="px-4 py-2 font-medium">Tests</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {traceability.rows.map((row) => (
                  <tr key={row.key} className="factory-row border-b border-border last:border-b-0">
                    <td className="px-4 py-2.5">
                      <span className="mr-2 font-mono text-xs text-muted-foreground">{row.key}</span>{row.title}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {row.testCaseKeys.length === 0 ? <span className="text-xs text-muted-foreground">—</span> : row.testCaseKeys.map((key) => <span key={key} className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-(length:--text-micro)">{key}</span>)}
                      </div>
                    </td>
                    <td className="px-4 py-2.5"><span className="factory-trace rounded-full border px-2 py-0.5 text-xs" data-trace={row.status}>{TRACE_LABELS[row.status]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editing === "new" ? (
        <TestCaseForm
          initial={{ title: "", type: "integration", requirementKeys: [], preconditions: "", steps: [""], expectedResult: "" }}
          requirementKeys={requirementOptions}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={(input) => void run(() => factoryProjectsApi.createTestCase(companyId, projectId, input), "Test case added.")}
        />
      ) : null}

      <section className="space-y-3" aria-label="Test cases">
        {testCases.length === 0 && editing !== "new" ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center">
            <p className="text-sm font-medium">No test cases yet</p>
            <p className="mt-1 text-sm text-muted-foreground">Generate the test plan with AI above, or add test cases yourself.</p>
          </div>
        ) : null}
        {testCases.map((testCase) => editing === testCase.id ? (
          <TestCaseForm
            key={testCase.id}
            initial={{ title: testCase.title, type: testCase.type, requirementKeys: testCase.requirementKeys, preconditions: testCase.preconditions, steps: testCase.steps, expectedResult: testCase.expectedResult }}
            requirementKeys={requirementOptions}
            busy={busy}
            onCancel={() => setEditing(null)}
            onSave={(input) => void run(() => factoryProjectsApi.updateTestCase(companyId, projectId, testCase.id, input), `${testCase.key} updated.`)}
          />
        ) : (
          <TestCaseCard
            key={testCase.id}
            testCase={testCase}
            locked={locked || busy}
            recording={recording === testCase.id}
            busy={busy}
            onEdit={() => { setEditing(testCase.id); setMessage(null); }}
            onDelete={() => void run(() => factoryProjectsApi.deleteTestCase(companyId, projectId, testCase.id), `${testCase.key} deleted.`)}
            onRecord={() => setRecording(testCase.id)}
            onRecordCancel={() => setRecording(null)}
            onRecordSave={(outcome, evidence) => void run(
              () => factoryProjectsApi.recordTestResult(companyId, projectId, testCase.id, { outcome, ...(evidence ? { evidence } : {}) }),
              `Recorded ${OUTCOME_LABELS[outcome].toLowerCase()} for ${testCase.key}.`,
            )}
          />
        ))}
      </section>

      {tests.recentResults.length > 0 ? (
        <section className="rounded-xl border border-border bg-card" aria-label="Recent results">
          <div className="border-b border-border px-4 py-3"><p className="text-sm font-semibold">Recent results</p></div>
          <ul className="divide-y divide-border">
            {tests.recentResults.slice(0, 15).map((result) => (
              <li key={result.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-sm">
                <span className="font-mono text-xs">{result.testCaseKey}</span>
                <OutcomePill outcome={result.outcome} />
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{result.evidence || "No evidence given"}</span>
                {result.sourceIssueId ? (
                  <Link to={`/issues/${result.sourceIssueIdentifier ?? result.sourceIssueId}`} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                    Agent task {result.sourceIssueIdentifier ?? ""}<ExternalLink className="h-3 w-3" />
                  </Link>
                ) : <span className="text-xs text-muted-foreground">Recorded by a person</span>}
                <span className="text-xs text-muted-foreground">{new Date(result.createdAt).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
