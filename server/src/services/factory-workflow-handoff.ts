import { and, eq, inArray } from "drizzle-orm";
import { agents, factoryWorkflowVersions, projectAccessMembers, projects, type Db } from "@paperclipai/db";
import { factoryWorkflowDefinitionSchema } from "@paperclipai/shared";
import { conflict, notFound } from "../errors.js";
import type { FactoryWorkflowHandoff } from "./factory-workflow-engine.js";

/** The part of the generation service a handoff reads: whether the approved pack is complete. */
export interface FactoryHandoffSource {
  handoff(companyId: string, projectId: string): Promise<{
    ready: boolean;
    missing: string[];
    baselineVersion: number;
    srdVersion: number;
    sldVersion: number;
    testPlanVersion: number;
    decisionsVersion: number;
    designVersion: number;
  }>;
}

export function factoryWorkflowProjectHandoff(db: Db, generation: FactoryHandoffSource) {
  /**
   * A run delivers a project: the approved pack must be complete, every agent
   * step needs an agent, and a private project's agents must be members.
   */
  return async function projectHandoff(companyId: string, workflowId: string, projectId: string, version: number): Promise<FactoryWorkflowHandoff> {
    const [project] = await db.select({ name: projects.name, visibility: projects.visibility }).from(projects)
      .where(and(eq(projects.companyId, companyId), eq(projects.id, projectId)));
    if (!project) throw notFound("Project not found");
    const handoff = await generation.handoff(companyId, projectId);
    if (!handoff.ready) {
      throw conflict(`This project's documents are not approved yet: ${handoff.missing.join(", ")}.`, { code: "handoff_not_ready", missing: handoff.missing });
    }
    const [revision] = await db.select({ definition: factoryWorkflowVersions.definition }).from(factoryWorkflowVersions).where(and(
      eq(factoryWorkflowVersions.companyId, companyId),
      eq(factoryWorkflowVersions.workflowId, workflowId),
      eq(factoryWorkflowVersions.version, version),
    ));
    if (!revision) throw notFound("Current factory workflow version not found");
    const definition = factoryWorkflowDefinitionSchema.parse(revision.definition);
    const agentSteps = definition.nodes.filter((node) => node.type === "agent_task");
    const unassigned = agentSteps.filter((node) => !node.config.agentId).map((node) => node.id);
    if (unassigned.length > 0) {
      throw conflict(`Choose an agent for every agent step before starting: ${unassigned.join(", ")}.`, { code: "unassigned_agent_steps", steps: unassigned });
    }
    if (project.visibility === "private") {
      const agentIds = [...new Set(agentSteps.map((node) => node.config.agentId!))];
      const members = agentIds.length > 0 ? await db.select({ subjectId: projectAccessMembers.subjectId }).from(projectAccessMembers).where(and(
        eq(projectAccessMembers.companyId, companyId),
        eq(projectAccessMembers.projectId, projectId),
        eq(projectAccessMembers.subjectType, "agent"),
        inArray(projectAccessMembers.subjectId, agentIds),
      )) : [];
      const memberIds = new Set(members.map((member) => member.subjectId));
      const outsiders = agentIds.filter((id) => !memberIds.has(id));
      if (outsiders.length > 0) {
        const names = await db.select({ name: agents.name }).from(agents).where(and(eq(agents.companyId, companyId), inArray(agents.id, outsiders)));
        throw conflict(`This project is private. Add these agents to its access list, or make the project open: ${names.map((row) => row.name).join(", ")}.`, { code: "agents_not_project_members" });
      }
    }
    return {
      projectId, projectName: project.name, baselineVersion: handoff.baselineVersion,
      srdVersion: handoff.srdVersion, sldVersion: handoff.sldVersion, testPlanVersion: handoff.testPlanVersion,
      decisionsVersion: handoff.decisionsVersion,
      designVersion: handoff.designVersion,
    };
  };
}
