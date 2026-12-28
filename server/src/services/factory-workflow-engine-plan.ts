import type {
  FactoryWorkflowDefinition,
  FactoryWorkflowNode,
  FactoryWorkflowNodeExecutionStatus,
} from "@paperclipai/shared";

/**
 * Pure graph semantics for Factory workflow runs. The engine owns persistence
 * and dispatch; this module only answers "given these node states, what
 * happens next" so it can be tested without a database.
 */

export interface PlannedNodeState {
  nodeId: string;
  status: FactoryWorkflowNodeExecutionStatus;
  output: Record<string, unknown> | null;
}

export interface FactoryWorkflowRunContext {
  trigger: Record<string, unknown>;
  nodes: Record<string, Record<string, unknown> | null>;
}

type ConditionConfig = Extract<FactoryWorkflowNode, { type: "condition" }>["config"];

const MAX_RETRY_BACKOFF_MS = 60 * 60 * 1000;

/** Exponential backoff before retry number `attempt + 1` (attempt is 1-based). */
export function retryBackoffMs(initialBackoffMs: number, completedAttempts: number): number {
  const exponent = Math.max(0, completedAttempts - 1);
  return Math.min(MAX_RETRY_BACKOFF_MS, initialBackoffMs * 2 ** exponent);
}

/**
 * Resolves a dot path. `trigger.x` and `nodes.<id>.x` read the run context;
 * any other path reads the trigger payload, so `priority` means `trigger.priority`.
 */
export function resolveRunField(path: string, context: FactoryWorkflowRunContext): unknown {
  const segments = path.split(".").map((segment) => segment.trim()).filter(Boolean);
  let current: unknown = segments[0] === "trigger" || segments[0] === "nodes" ? context : context.trigger;
  for (const segment of segments) {
    if (current === null || typeof current !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function looselyEquals(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (actual === null || actual === undefined || expected === null || expected === undefined) return false;
  if (typeof actual === "object") return false;
  return String(actual) === String(expected);
}

/** Closed operator set: no expressions are ever evaluated. */
export function evaluateCondition(config: ConditionConfig, context: FactoryWorkflowRunContext): boolean {
  const actual = resolveRunField(config.field, context);
  const expected = config.value ?? null;
  switch (config.operator) {
    case "equals":
      return looselyEquals(actual, expected);
    case "not_equals":
      return !looselyEquals(actual, expected);
    case "contains":
      if (typeof actual === "string") return expected !== null && actual.includes(String(expected));
      if (Array.isArray(actual)) return actual.some((item) => looselyEquals(item, expected));
      return false;
    case "greater_than":
    case "less_than": {
      const left = toFiniteNumber(actual);
      const right = toFiniteNumber(expected);
      if (left === null || right === null) return false;
      return config.operator === "greater_than" ? left > right : left < right;
    }
    case "is_empty":
      return isEmptyValue(actual);
    case "is_not_empty":
      return !isEmptyValue(actual);
  }
}

type EdgeState = "live" | "dead" | "unresolved";

function edgeState(
  edge: FactoryWorkflowDefinition["edges"][number],
  source: FactoryWorkflowNode,
  state: PlannedNodeState | undefined,
): EdgeState {
  if (!state) return "unresolved";
  if (state.status === "skipped") return "dead";
  if (state.status !== "succeeded") return "unresolved";
  if (source.type !== "condition") return "live";
  const result = state.output?.result;
  if (typeof result !== "boolean") return "dead";
  return edge.label === (result ? "yes" : "no") ? "live" : "dead";
}

/**
 * Decides which pending nodes become ready or skipped. A join with policy
 * `all` waits until every incoming branch has resolved; every other node
 * (including `any` joins) starts on its first live incoming edge. A node
 * whose incoming edges are all dead is skipped, which carries an untaken
 * condition branch forward. Call repeatedly until it returns nothing.
 */
export function planReadiness(
  definition: Pick<FactoryWorkflowDefinition, "nodes" | "edges">,
  states: ReadonlyMap<string, PlannedNodeState>,
): Array<{ nodeId: string; status: "ready" | "skipped" }> {
  const nodeById = new Map(definition.nodes.map((node) => [node.id, node]));
  const changes: Array<{ nodeId: string; status: "ready" | "skipped" }> = [];
  for (const node of definition.nodes) {
    if (states.get(node.id)?.status !== "pending") continue;
    const incoming = definition.edges
      .filter((edge) => edge.target === node.id)
      .map((edge) => {
        const source = nodeById.get(edge.source);
        return source ? edgeState(edge, source, states.get(source.id)) : "dead";
      });
    if (incoming.length === 0) continue;
    const live = incoming.filter((state) => state === "live").length;
    const unresolved = incoming.filter((state) => state === "unresolved").length;
    const waitsForAll = node.type === "join" && node.config.joinPolicy === "all";
    if (waitsForAll) {
      if (unresolved > 0) continue;
      changes.push({ nodeId: node.id, status: live > 0 ? "ready" : "skipped" });
    } else if (live > 0) {
      changes.push({ nodeId: node.id, status: "ready" });
    } else if (unresolved === 0) {
      changes.push({ nodeId: node.id, status: "skipped" });
    }
  }
  return changes;
}
