import { describe, expect, it } from "vitest";
import {
  assertFactoryWorkflowExecutionTransition,
  assertFactoryWorkflowNodeExecutionTransition,
  canTransitionFactoryWorkflowExecution,
  canTransitionFactoryWorkflowNodeExecution,
} from "./factory-workflow-executions.js";

describe("factory workflow execution transitions", () => {
  it("allows a run to pause for approval and resume", () => {
    expect(canTransitionFactoryWorkflowExecution("queued", "running")).toBe(true);
    expect(canTransitionFactoryWorkflowExecution("running", "waiting_approval")).toBe(true);
    expect(canTransitionFactoryWorkflowExecution("waiting_approval", "running")).toBe(true);
  });

  it("keeps terminal execution states immutable", () => {
    expect(canTransitionFactoryWorkflowExecution("completed", "running")).toBe(false);
    expect(canTransitionFactoryWorkflowExecution("failed", "queued")).toBe(false);
    expect(canTransitionFactoryWorkflowExecution("cancelled", "running")).toBe(false);
    expect(() => assertFactoryWorkflowExecutionTransition("completed", "running")).toThrow(
      "Invalid factory workflow execution transition: completed -> running",
    );
  });

  it("supports bounded node retry only from failed to ready", () => {
    expect(canTransitionFactoryWorkflowNodeExecution("failed", "ready")).toBe(true);
    expect(canTransitionFactoryWorkflowNodeExecution("succeeded", "ready")).toBe(false);
    expect(() => assertFactoryWorkflowNodeExecutionTransition("succeeded", "ready")).toThrow();
  });

  it("supports approval node suspension and continuation", () => {
    expect(canTransitionFactoryWorkflowNodeExecution("running", "waiting_approval")).toBe(true);
    expect(canTransitionFactoryWorkflowNodeExecution("waiting_approval", "running")).toBe(true);
    expect(canTransitionFactoryWorkflowNodeExecution("waiting_approval", "succeeded")).toBe(true);
  });
});
