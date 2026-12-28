import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Search, Trash2, X } from "lucide-react";
import type { FactoryWorkflowNode } from "@paperclipai/shared";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { cn } from "../../lib/utils";
import type { FactoryWorkflowNodeType } from "../../lib/workflow-editor";
import type { FactoryWorkflowNodeExecution } from "../../api/factory-workflows";
import { AgentStatusCapsule, StatusBadge } from "../StatusBadge";
import { factoryAgentActivity, factoryRunStatusBadge } from "../FactoryWorkflowRunsPanel";
import { NODE_CATEGORIES, NODE_DRAG_MIME, NODE_ICON_COLORS, NODE_LIBRARY, NODE_TITLES, NodeIcon, nodeHeading } from "./node-meta";

function SlidePanel({ open, label, className, children }: { open: boolean; label: string; className?: string; children: ReactNode }) {
  return (
    <aside
      aria-label={label}
      aria-hidden={!open}
      inert={!open}
      data-open={open}
      className={cn("factory-panel absolute inset-y-0 right-0 z-10 flex max-w-full flex-col overflow-hidden border-l border-border bg-card", className)}
    >
      {children}
    </aside>
  );
}

/** Slide-in list of steps to add, like n8n's nodes panel. Click to add, or drag onto the canvas. */
export function FactoryNodesPanel({
  open,
  title,
  onClose,
  onPick,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  onPick: (type: FactoryWorkflowNodeType) => void;
}) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setQuery("");
    const frame = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return NODE_CATEGORIES.map((category) => ({
      ...category,
      items: NODE_LIBRARY.filter((item) => category.types.includes(item.type)
        && (!needle || `${item.label} ${item.description} ${category.label}`.toLowerCase().includes(needle))),
    })).filter((category) => category.items.length > 0);
  }, [query]);

  function onDragStart(event: DragEvent<HTMLButtonElement>, type: FactoryWorkflowNodeType) {
    event.dataTransfer.setData(NODE_DRAG_MIME, type);
    event.dataTransfer.effectAllowed = "copy";
  }

  return (
    <SlidePanel open={open} label="Add a step" className="w-80">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{title}</p>
          <p className="text-(length:--text-micro) text-muted-foreground">Click to add, or drag onto the canvas.</p>
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}><X className="h-4 w-4" /></Button>
      </div>
      <label className="mx-3 mt-3 flex items-center gap-2 rounded-md border border-input bg-background px-2.5 py-2 text-sm">
        <Search className="h-3.5 w-3.5 text-muted-foreground" />
        <input
          ref={searchRef}
          aria-label="Search steps"
          placeholder="Search steps…"
          className="min-w-0 flex-1 bg-transparent outline-none"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose();
            if (event.key === "Enter" && matches[0]?.items[0]) onPick(matches[0].items[0].type);
          }}
        />
      </label>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {matches.length === 0 ? <p className="px-1 text-xs text-muted-foreground">No steps match “{query}”.</p> : null}
        {matches.map((category) => (
          <div key={category.id}>
            <p className="mb-1.5 px-1 text-(length:--text-nano) font-semibold uppercase tracking-wider text-muted-foreground">{category.label}</p>
            <div className="space-y-1">
              {category.items.map((item) => (
                <button
                  key={item.type}
                  type="button"
                  draggable
                  onDragStart={(event) => onDragStart(event, item.type)}
                  onClick={() => onPick(item.type)}
                  className="factory-panel-item flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left"
                >
                  <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background", NODE_ICON_COLORS[item.type])}>
                    <NodeIcon type={item.type} className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{item.label}</span>
                    <span className="block truncate text-xs text-muted-foreground">{item.description}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </SlidePanel>
  );
}

type DetailsTab = "input" | "parameters" | "output";

function JsonBlock({ value }: { value: unknown }) {
  return <pre className="max-h-64 overflow-auto rounded-md border border-border bg-muted/30 p-2 text-(length:--text-micro) leading-5">{JSON.stringify(value, null, 2)}</pre>;
}

/** Slide-in step details, like n8n's node view: what came in, its settings, what it produced. */
export function FactoryStepDetailsPanel({
  node,
  run,
  upstream,
  parameters,
  onClose,
  onDelete,
}: {
  node: FactoryWorkflowNode | null;
  run: FactoryWorkflowNodeExecution | null;
  upstream: Array<{ node: FactoryWorkflowNode; run: FactoryWorkflowNodeExecution | null; label?: string }>;
  parameters: ReactNode;
  onClose: () => void;
  onDelete: (nodeId: string) => void;
}) {
  const [tab, setTab] = useState<DetailsTab>("parameters");
  const nodeId = node?.id ?? null;
  useEffect(() => { setTab("parameters"); }, [nodeId]);

  const tabs: Array<{ id: DetailsTab; label: string }> = [
    { id: "input", label: "Input" },
    { id: "parameters", label: "Parameters" },
    { id: "output", label: "Output" },
  ];

  return (
    <SlidePanel open={node != null} label="Step details" className="w-96">
      {node ? (
        <>
          <div className="flex items-center gap-3 border-b border-border px-4 py-3">
            <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background", NODE_ICON_COLORS[node.type])}>
              <NodeIcon type={node.type} className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold capitalize">{nodeHeading(node)}</p>
              <p className="truncate font-mono text-(length:--text-micro) text-muted-foreground">{NODE_TITLES[node.type]} · {node.id}</p>
            </div>
            {run ? <StatusBadge {...factoryRunStatusBadge(run.status)} /> : null}
            <Button size="icon-sm" variant="ghost" aria-label="Delete step" onClick={() => onDelete(node.id)}><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button>
            <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}><X className="h-4 w-4" /></Button>
          </div>
          <div role="tablist" aria-label="Step details" className="flex gap-1 border-b border-border px-3">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className="factory-panel-tab px-2.5 py-2 text-xs font-medium"
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" role="tabpanel">
            {tab === "parameters" ? parameters : null}

            {tab === "input" ? (
              upstream.length === 0 ? (
                <p className="text-xs text-muted-foreground">This step starts the workflow, so it receives the trigger payload.</p>
              ) : upstream.map((item) => (
                <div key={item.node.id} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-medium capitalize">{item.run?.work?.agent?.name ?? nodeHeading(item.node)}{item.label ? ` · ${item.label}` : ""}</span>
                    {item.run ? <StatusBadge {...factoryRunStatusBadge(item.run.status)} /> : <span className="text-(length:--text-micro) text-muted-foreground">Not run yet</span>}
                  </div>
                  {item.run?.output ? <JsonBlock value={item.run.output} /> : <p className="text-(length:--text-micro) text-muted-foreground">No data received yet.</p>}
                </div>
              ))
            ) : null}

            {tab === "output" ? (
              !run ? (
                <p className="text-xs text-muted-foreground">Start a run (or a preview) to see what this step produces.</p>
              ) : (
                <>
                  {run.work ? (
                    <div className="space-y-2 rounded-lg border border-border p-3 text-xs">
                      <div className="flex items-center gap-2">
                        <AgentStatusCapsule status={factoryAgentActivity(run).status} />
                        <span className="font-medium">{run.work.agent?.name ?? "Unassigned"}</span>
                        <span className="text-muted-foreground">· {factoryAgentActivity(run).label}</span>
                      </div>
                      <p className="truncate text-muted-foreground">{run.work.issue.title}</p>
                      {run.issueId ? <Link className="font-mono text-primary hover:underline" to={`/issues/${run.issueId}`}>{run.work.issue.identifier ?? "Open task"}</Link> : null}
                    </div>
                  ) : null}
                  {run.approvalId ? <Link className="text-xs text-primary hover:underline" to={`/approvals/${run.approvalId}`}>Open approval</Link> : null}
                  {run.error ? <p className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">{run.error}</p> : null}
                  <p className="text-(length:--text-micro) text-muted-foreground">Attempt {run.attempt}</p>
                  {run.output ? <JsonBlock value={run.output} /> : <p className="text-xs text-muted-foreground">No output yet.</p>}
                </>
              )
            ) : null}
          </div>
        </>
      ) : null}
    </SlidePanel>
  );
}
