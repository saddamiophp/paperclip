import { useCallback, useEffect, useState } from "react";
import { isTerminalFactoryWorkflowExecutionStatus } from "@paperclipai/shared";
import { Ban, Play, Power, RefreshCw } from "lucide-react";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { AgentStatusCapsule, StatusBadge } from "./StatusBadge";
import {
  factoryWorkflowsApi,
  type FactoryWorkflowExecution,
  type FactoryWorkflowExecutionDetail,
  type FactoryWorkflowNodeExecution,
} from "../api/factory-workflows";

// Live runs refresh while open; a finished run never changes again.
const LIVE_REFRESH_MS = 4_000;

/** Maps run and node states onto the shared status vocabulary. */
export function factoryRunStatusBadge(status: string): { status: string; label: string } {
  switch (status) {
    case "waiting_approval": return { status: "pending_approval", label: "waiting approval" };
    case "ready": return { status: "queued", label: "ready" };
    case "skipped": return { status: "archived", label: "skipped" };
    default: return { status, label: status.replaceAll("_", " ") };
  }
}

const LIVE_RUN_STATUSES = new Set(["queued", "running", "scheduled_retry"]);

/**
 * What the step's agent is doing, in the shared agent status vocabulary:
 * `running` while a heartbeat run is executing this task (the capsule
 * pulses), otherwise the agent's own status.
 */
export function factoryAgentActivity(node: FactoryWorkflowNodeExecution): { status: string; label: string } {
  const agent = node.work?.agent;
  if (!agent) return { status: "idle", label: "Unassigned" };
  if (node.work?.run && LIVE_RUN_STATUSES.has(node.work.run.status)) {
    return { status: "running", label: node.work.run.status === "running" ? "Working" : "Starting" };
  }
  if (agent.status === "error") return { status: "error", label: "Agent error" };
  if (agent.status === "paused") return { status: "paused", label: "Paused" };
  return { status: "idle", label: node.status === "running" ? "Waiting to start" : "Idle" };
}

function RunStatus({ status }: { status: string }) {
  const badge = factoryRunStatusBadge(status);
  return <StatusBadge status={badge.status} label={badge.label} />;
}

function formatTime(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

function parsePayload(text: string): Record<string, unknown> | null {
  if (text.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export function FactoryWorkflowRunsPanel({
  companyId,
  workflowId,
  workflowStatus,
  hasUnsavedChanges,
  onActivated,
  onRunNodesChange,
}: {
  companyId: string | null;
  workflowId: string | null;
  workflowStatus: string | null;
  hasUnsavedChanges: boolean;
  onActivated: () => void;
  onRunNodesChange: (nodes: Record<string, FactoryWorkflowNodeExecution> | null) => void;
}) {
  const [runs, setRuns] = useState<FactoryWorkflowExecution[]>([]);
  const [selected, setSelected] = useState<FactoryWorkflowExecutionDetail | null>(null);
  const [payloadText, setPayloadText] = useState("{}");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadRuns = useCallback(async () => {
    if (!companyId || !workflowId) return [];
    try {
      const list = await factoryWorkflowsApi.listExecutions(companyId, workflowId);
      setRuns(list);
      return list;
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load workflow runs.");
      return [];
    }
  }, [companyId, workflowId]);

  const loadRun = useCallback(async (executionId: string) => {
    if (!companyId || !workflowId) return;
    try {
      setSelected(await factoryWorkflowsApi.getExecution(companyId, workflowId, executionId));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load this run.");
    }
  }, [companyId, workflowId]);

  useEffect(() => {
    setRuns([]);
    setSelected(null);
    setError(null);
    // Open the newest run so the canvas shows live step status straight away.
    void loadRuns().then((list) => {
      const newest = list[0];
      if (newest) void loadRun(newest.id);
    });
  }, [loadRuns, loadRun]);

  useEffect(() => {
    onRunNodesChange(selected ? Object.fromEntries(selected.nodes.map((node) => [node.nodeId, node])) : null);
  }, [selected, onRunNodesChange]);

  const selectedId = selected?.id ?? null;
  const selectedLive = selected ? !isTerminalFactoryWorkflowExecutionStatus(selected.status) : false;
  useEffect(() => {
    if (!selectedId || !selectedLive) return;
    const timer = setInterval(() => {
      void loadRun(selectedId);
      void loadRuns();
    }, LIVE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [selectedId, selectedLive, loadRun, loadRuns]);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "The request failed.");
    } finally {
      setBusy(false);
    }
  }

  if (!companyId || !workflowId) {
    return <p className="text-xs text-muted-foreground">Save this workflow to activate and run it.</p>;
  }

  const isActive = workflowStatus === "active";
  const payload = parsePayload(payloadText);

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-start gap-3">
        {isActive ? (
          <>
            <label className="block min-w-64 flex-1 space-y-1.5 text-muted-foreground">
              Trigger payload (JSON object, read by condition fields)
              <textarea
                className="w-full rounded-md border border-input bg-background px-2.5 py-2 font-mono text-xs text-foreground"
                rows={2}
                value={payloadText}
                onChange={(event) => setPayloadText(event.target.value)}
              />
            </label>
            <Button
              size="sm"
              disabled={busy || payload === null}
              onClick={() => act(async () => {
                const run = await factoryWorkflowsApi.startExecution(companyId, workflowId, payload ?? {});
                setSelected(run);
                await loadRuns();
                await loadRun(run.id);
              })}
            >
              <Play className="mr-1.5 h-3.5 w-3.5" />Run workflow
            </Button>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy} onClick={() => act(async () => {
              await factoryWorkflowsApi.activate(companyId, workflowId);
              onActivated();
            })}>
              <Power className="mr-1.5 h-3.5 w-3.5" />Activate workflow
            </Button>
            <span className="text-muted-foreground">Only an active workflow can run. Activation uses the latest saved version.</span>
          </div>
        )}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => act(async () => {
          await loadRuns();
          if (selectedId) await loadRun(selectedId);
        })}>
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />Refresh
        </Button>
      </div>
      {isActive && hasUnsavedChanges ? (
        <p className="text-muted-foreground">You have unsaved edits. A run uses the last saved version.</p>
      ) : null}
      {payload === null ? <p className="text-destructive">The trigger payload must be a JSON object.</p> : null}
      {error ? <p className="text-destructive" role="alert">{error}</p> : null}

      <div className="grid gap-3 lg:grid-cols-3">
        <div className="space-y-1">
          <p className="text-(length:--text-micro) font-semibold uppercase tracking-wider text-muted-foreground">Runs</p>
          {runs.length === 0 ? <p className="text-muted-foreground">No runs yet.</p> : runs.slice(0, 20).map((run) => (
            <button
              key={run.id}
              type="button"
              onClick={() => void loadRun(run.id)}
              className={`flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left ${selectedId === run.id ? "border-primary bg-accent" : "border-border hover:bg-accent"}`}
            >
              <span className="min-w-0">
                <span className="block truncate font-mono">{run.id.slice(0, 8)} · v{run.workflowVersion}</span>
                <span className="block truncate text-muted-foreground">{formatTime(run.createdAt)}</span>
              </span>
              <RunStatus status={run.status} />
            </button>
          ))}
        </div>

        {selected ? (
          <div className="min-w-0 space-y-2 lg:col-span-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono">{selected.id}</span>
              <RunStatus status={selected.status} />
              {selected.outcome ? <span className="text-muted-foreground">outcome: <strong>{selected.outcome}</strong></span> : null}
              {selectedLive ? (
                <Button size="xs" variant="outline" disabled={busy} className="ml-auto" onClick={() => act(async () => {
                  setSelected(await factoryWorkflowsApi.cancelExecution(companyId, workflowId, selected.id));
                  await loadRuns();
                })}>
                  <Ban className="mr-1 h-3 w-3" />Cancel run
                </Button>
              ) : null}
            </div>
            {selected.error ? <p className="text-destructive">{selected.error}</p> : null}
            <div className="overflow-x-auto rounded-md border border-border">
              <table className="w-full text-left">
                <thead className="bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5 font-medium">Step</th>
                    <th className="px-2 py-1.5 font-medium">Type</th>
                    <th className="px-2 py-1.5 font-medium">Status</th>
                    <th className="px-2 py-1.5 font-medium">Attempt</th>
                    <th className="px-2 py-1.5 font-medium">Work item</th>
                    <th className="px-2 py-1.5 font-medium">Agent</th>
                    <th className="px-2 py-1.5 font-medium">Note</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.nodes.map((node) => (
                    <tr key={node.id} className="border-t border-border">
                      <td className="px-2 py-1.5 font-mono">{node.nodeId}</td>
                      <td className="px-2 py-1.5">{node.nodeType.replaceAll("_", " ")}</td>
                      <td className="px-2 py-1.5"><RunStatus status={node.status} /></td>
                      <td className="px-2 py-1.5 tabular-nums">{node.attempt}</td>
                      <td className="px-2 py-1.5">
                        {node.issueId ? <Link className="font-mono text-primary hover:underline" to={`/issues/${node.issueId}`}>{node.work?.issue.identifier ?? "Open task"}</Link>
                          : node.approvalId ? <Link className="text-primary hover:underline" to={`/approvals/${node.approvalId}`}>Open approval</Link>
                          : "—"}
                      </td>
                      <td className="px-2 py-1.5">
                        {node.work?.agent ? (
                          <span className="inline-flex items-center gap-1.5">
                            <AgentStatusCapsule status={factoryAgentActivity(node).status} />
                            {node.work.agent.name}
                          </span>
                        ) : node.issueId ? <span className="text-muted-foreground">Unassigned</span> : "—"}
                      </td>
                      <td className="px-2 py-1.5 text-muted-foreground">
                        {node.status === "ready" && node.nextAttemptAt ? `Retry at ${formatTime(node.nextAttemptAt)}` : node.error ?? ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-muted-foreground">
              Mark a task done to continue, or cancel it to fail that attempt. Decide approvals in Approvals.
            </p>
          </div>
        ) : (
          <p className="text-muted-foreground lg:col-span-2">Select a run to see each step.</p>
        )}
      </div>
    </div>
  );
}
