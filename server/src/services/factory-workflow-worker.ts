import type { Db } from "@paperclipai/db";
import type { createDeliveryWorkCoordinator } from "./delivery-work-coordinator.js";
import { DELIVERY_QUEUES } from "./delivery-work-notifications.js";
import { factoryWorkflowEngine, type FactoryWorkflowEngineDeps } from "./factory-workflow-engine.js";
import { subscribeAllCompanyLiveEvents } from "./live-events.js";

type Coordinator = Pick<ReturnType<typeof createDeliveryWorkCoordinator>, "register">;
const engineWakes = new WeakMap<Db, () => void>();

/** Asks the engine to inspect runs now: after a run starts or is cancelled. */
export function wakeFactoryWorkflowWork(db: Db): void {
  engineWakes.get(db)?.();
}

/**
 * Trigger: a started run (direct wake), activity on an issue or approval a run
 * is waiting on, or a retry deadline. Source of truth: the execution and node
 * rows, re-read on every pass; startup runs one pass, which reconstructs the
 * waits after a restart. Pending: a queued run, a due ready node, or a
 * finished issue / decided approval still to apply. Quiet: no SQL until a
 * watched entity changes or the next retry deadline arrives.
 */
export function registerFactoryWorkflowWork(db: Db, coordinator: Coordinator, deps: FactoryWorkflowEngineDeps = {}) {
  const engine = factoryWorkflowEngine(db, deps);
  let watched = new Set<string>();
  let nextDeadline: number | null = null;
  let pending = true;

  function remember(waits: Awaited<ReturnType<typeof engine.readOpenWaits>>) {
    watched = waits.watchedEntityIds;
    nextDeadline = waits.nextAttemptAt;
    pending = waits.actionableExecutionIds.length > 0;
  }

  const worker = coordinator.register(DELIVERY_QUEUES.factoryWorkflowExecutions, {
    retryMs: 5_000,
    coalesceMs: 250,
    async run(signal) {
      if (signal.aborted) return;
      remember(await engine.advanceDue());
    },
    async hasPending() {
      return pending;
    },
    nextRunAt: () => nextDeadline,
  });
  engineWakes.set(db, worker.wake);

  // Issue status changes and approval decisions all log activity. Only an
  // entity a live run is waiting on wakes the engine; everything else is a
  // set lookup with no database work.
  const unsubscribe = subscribeAllCompanyLiveEvents((event) => {
    if (event.type !== "activity.logged" || watched.size === 0) return;
    const { entityType, entityId, issueId } = event.payload as Record<string, unknown>;
    const hit = (entityType === "issue" || entityType === "approval") && typeof entityId === "string" && watched.has(entityId);
    if (hit || (typeof issueId === "string" && watched.has(issueId))) {
      pending = true;
      worker.wake();
    }
  });

  const stop = () => {
    unsubscribe();
    if (engineWakes.get(db) === worker.wake) engineWakes.delete(db);
  };
  return { ...worker, stop, engine };
}
