import type {
  CreateFactoryReleaseInput,
  FactoryReleaseReadiness,
  FactoryReleaseStatus,
  AddFactoryDesignArtifactVersionInput,
  CreateFactoryDesignArtifactInput,
  FactoryDesignArtifactKind,
  FactoryDesignStatus,
  StartFactoryDesignBriefGenerationInput,
  UpdateFactoryDesignArtifactInput,
  AddFactorySecurityEvidenceInput,
  ChangeFactorySecurityStatusInput,
  CreateFactorySecurityFindingInput,
  FactorySecurityCategory,
  FactorySecurityEventType,
  FactorySecuritySeverity,
  FactorySecurityStatus,
  FactorySecuritySummary,
  RequestFactorySecurityRiskAcceptanceInput,
  StartFactorySecurityReviewInput,
  UpdateFactorySecurityFindingInput,
  CreateFactoryDecisionInput,
  FactoryDecisionLogStatus,
  FactoryDecisionStatus,
  StartFactoryDecisionsGenerationInput,
  UpdateFactoryDecisionInput,
  CreateFactoryProjectWorkflowInput,
  CreateFactoryTestCaseInput,
  FactoryTestOutcome,
  FactoryTestPlanStatus,
  FactoryTestType,
  FactoryTraceability,
  RecordFactoryTestResultInput,
  StartFactoryTestPlanGenerationInput,
  UpdateFactoryTestCaseInput,
  CreateFactoryRequirementInput,
  AnswerFactoryIdeaInput,
  FactoryIdeaAnswers,
  FactoryIdeaQuestion,
  FactoryLearningProposal,
  FactorySrdVersion,
  FactoryIdeaStage,
  ReviseFactoryIdeaSrdInput,
  StartFactoryIdeaInput,
  FactoryDocumentKind,
  FactoryDocumentStatus,
  FactoryGenerationKind,
  FactoryGenerationStatus,
  FactoryWorkflowTemplateId,
  StartFactoryIntakeSpecGenerationInput,
  StartFactorySdlcGenerationInput,
  FactoryIntakeAnswers,
  FactoryIntakeIssue,
  FactoryIntakeQuestionnaire,
  FactoryIntakeStatus,
  FactoryRequirementBaselineEntry,
  FactoryRequirementKind,
  FactoryRequirementPriority,
  FactoryRequirementStatus,
  FactorySpecStatus,
  UpdateFactoryRequirementInput,
} from "@paperclipai/shared";
import { ApiError, api } from "./client";
import type { FactoryWorkflowListItem, PersistedFactoryWorkflow } from "./factory-workflows";

export interface FactoryIntake {
  project: { id: string; name: string; archivedAt: string | null };
  questionnaire: FactoryIntakeQuestionnaire;
  status: FactoryIntakeStatus;
  answers: FactoryIntakeAnswers;
  brief: string | null;
  progress: { answered: number; required: number };
  submittedAt: string | null;
  updatedAt: string | null;
}

export interface FactoryRequirement {
  id: string;
  projectId: string;
  number: number;
  key: string;
  title: string;
  description: string;
  kind: FactoryRequirementKind;
  priority: FactoryRequirementPriority;
  acceptanceCriteria: string[];
  status: FactoryRequirementStatus;
  createdAt: string;
  updatedAt: string;
}

export interface FactorySpec {
  id: string;
  projectId: string;
  status: FactorySpecStatus;
  approvalId: string | null;
  approval: { id: string; status: string; decidedAt: string | null } | null;
  reviewNote: string | null;
  baselineVersion: number;
  approvedBaseline: FactoryRequirementBaselineEntry[] | null;
  approvedAt: string | null;
  requirements: FactoryRequirement[];
}

export interface FactoryCommandCenterProject {
  id: string;
  name: string;
  status: string;
  color: string | null;
  updatedAt: string;
  intake: { status: FactoryIntakeStatus | "not_started"; progress: { answered: number; required: number } };
  /** Idea path: whether the idea is described, how many questions were asked (null before), and the latest handover's status. */
  idea: {
    described: boolean;
    questionCount: number | null;
    handover: FactoryGenerationStatus | null;
    /** The latest handover is a drafted delivery workflow, and the state of its latest run. */
    deliveryWorkflow: boolean;
    deliveryRun: "none" | "running" | "completed" | "stopped" | null;
    releasePending: boolean;
    learningPending: boolean;
    hiresPending: number;
  };
  spec: { status: FactorySpecStatus; baselineVersion: number; approvalId: string | null; requirementCount: number; approvedCount: number };
  documents: Record<FactoryDocumentKind, { status: FactoryDocumentStatus; approvedVersion: number; hasDraft: boolean }>;
  generating: FactoryGenerationKind[];
  tests: { status: FactoryTestPlanStatus; baselineVersion: number; testCaseCount: number; coveragePercent: number; passPercent: number; failing: number } | null;
  decisions: { status: FactoryDecisionLogStatus; baselineVersion: number; inForce: number; drafts: number } | null;
  security: FactorySecuritySummary | null;
  release: { version: string; status: FactoryReleaseStatus; ready: boolean; decidedAt: string | null } | null;
  design: { status: FactoryDesignStatus; approvedVersion: number; version: number; artifactCount: number; pendingArtifacts: number } | null;
}

export interface FactoryDesignArtifactVersion {
  id: string;
  artifactId: string;
  version: number;
  url: string;
  note: string;
  sourceIssueId: string | null;
  sourceIssueIdentifier: string | null;
  createdByAgentName: string | null;
  createdByUserId: string | null;
  createdAt: string;
}

export interface FactoryDesignArtifact {
  id: string;
  number: number;
  key: string;
  title: string;
  kind: FactoryDesignArtifactKind;
  description: string;
  requirementKeys: string[];
  latestVersion: number;
  approvedVersion: number;
  createdAt: string;
  updatedAt: string;
  versions: FactoryDesignArtifactVersion[];
}

export interface FactoryReleaseRecord {
  id: string;
  version: string;
  notes: string;
  status: FactoryReleaseStatus;
  approvalId: string | null;
  readiness: FactoryReleaseReadiness;
  ready: boolean;
  overrideReason: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface FactoryRelease {
  project: { id: string; name: string };
  readiness: FactoryReleaseReadiness;
  releases: FactoryReleaseRecord[];
}

export interface FactoryDesign {
  project: { id: string; name: string };
  brief: {
    body: string;
    version: number;
    status: FactoryDesignStatus;
    approvalId: string | null;
    approval: { id: string; status: string; decidedAt: string | null } | null;
    reviewNote: string | null;
    submittedVersion: number | null;
    approvedVersion: number;
    approvedBody: string | null;
    approvedAt: string | null;
    updatedAt: string;
  };
  artifacts: FactoryDesignArtifact[];
  specApproved: boolean;
  requirementKeys: string[];
  pendingChanges: { brief: boolean; artifacts: string[] };
  importWarnings: string[];
}

export interface FactorySecurityEvent {
  id: string;
  findingId: string;
  type: FactorySecurityEventType;
  fromStatus: FactorySecurityStatus | null;
  toStatus: FactorySecurityStatus | null;
  note: string;
  url: string | null;
  sourceIssueId: string | null;
  sourceIssueIdentifier: string | null;
  actorAgentId: string | null;
  actorAgentName: string | null;
  actorUserId: string | null;
  createdAt: string;
}

export interface FactorySecurityFinding {
  id: string;
  number: number;
  key: string;
  title: string;
  severity: FactorySecuritySeverity;
  category: FactorySecurityCategory;
  description: string;
  location: string;
  recommendation: string;
  requirementKeys: string[];
  status: FactorySecurityStatus;
  approvalId: string | null;
  riskRationale: string | null;
  sourceIssueId: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** The agent task fixing this finding, and the one re-checking the latest fix. */
  fixTask: FactorySecurityTask | null;
  checkTask: FactorySecurityTask | null;
  events: FactorySecurityEvent[];
}

export interface FactorySecurityTask {
  id: string;
  identifier: string | null;
  title: string;
  status: string;
  agentName: string | null;
}

export interface FactorySecurity {
  project: { id: string; name: string };
  findings: FactorySecurityFinding[];
  summary: FactorySecuritySummary;
  requirementKeys: string[];
  importWarnings: string[];
}

export interface FactoryDecision {
  id: string;
  number: number;
  key: string;
  title: string;
  context: string;
  decision: string;
  consequences: string;
  alternatives: string[];
  requirementKeys: string[];
  supersedesKey: string | null;
  supersededByKey: string | null;
  status: FactoryDecisionStatus;
  approvedAt: string | null;
  updatedAt: string;
}

export interface FactoryDecisions {
  log: {
    status: FactoryDecisionLogStatus;
    baselineVersion: number;
    approvalId: string | null;
    approval: { id: string; status: string; decidedAt: string | null } | null;
    reviewNote: string | null;
    approvedAt: string | null;
  };
  specApproved: boolean;
  requirementKeys: string[];
  decisions: FactoryDecision[];
  summary: { inForce: number; drafts: number; superseded: number };
}

export interface FactoryTestCase {
  id: string;
  number: number;
  key: string;
  title: string;
  type: FactoryTestType;
  requirementKeys: string[];
  preconditions: string;
  steps: string[];
  expectedResult: string;
  status: "draft" | "approved";
  latestResult: { outcome: FactoryTestOutcome; evidence: string; createdAt: string } | null;
  updatedAt: string;
}

export interface FactoryTestResult {
  id: string;
  testCaseId: string;
  testCaseKey: string;
  outcome: FactoryTestOutcome;
  evidence: string;
  sourceIssueId: string | null;
  sourceIssueIdentifier: string | null;
  reportedByAgentId: string | null;
  reportedByUserId: string | null;
  createdAt: string;
}

export interface FactoryTests {
  plan: {
    status: FactoryTestPlanStatus;
    baselineVersion: number;
    approvalId: string | null;
    approval: { id: string; status: string; decidedAt: string | null } | null;
    reviewNote: string | null;
    approvedAt: string | null;
  };
  specApproved: boolean;
  testCases: FactoryTestCase[];
  recentResults: FactoryTestResult[];
  importWarnings: string[];
  traceability: FactoryTraceability;
}

export interface FactoryGenerationJob {
  id: string;
  projectId: string;
  kind: FactoryGenerationKind;
  status: FactoryGenerationStatus;
  issueId: string | null;
  issueIdentifier: string | null;
  issueStatus: string | null;
  agentId: string | null;
  agentName: string | null;
  feedback: string | null;
  error: string | null;
  warnings: string[];
  result: Record<string, unknown> | null;
  createdAt: string;
  finishedAt: string | null;
}

export type FactoryGenerationJobs = Record<FactoryGenerationKind, FactoryGenerationJob | null>;

/** The idea-to-delivery page: idea, questions, SRD and delivery, as the server derives them. */
/** One step of a delivery run: an agent task or a board approval. */
export interface FactoryDeliveryStep {
  nodeId: string;
  type: string;
  title: string;
  role: string | null;
  status: string;
  issue: { id: string; identifier: string | null; status: string } | null;
  approval: { id: string; status: string } | null;
}

/** The delivery workflow the manager drafted, and its latest run. */
export interface FactoryDeliveryWorkflow {
  workflowId: string;
  name: string;
  status: string;
  version: number;
  agentSteps: number;
  /** Workflow roles no company agent can fill: delivery cannot start until they are added. */
  missingRoles: string[];
  run: {
    id: string;
    status: string;
    outcome: string | null;
    error: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    deliveryIssueId: string | null;
    steps: FactoryDeliveryStep[];
  } | null;
}

export interface FactoryIdeaState {
  project: { id: string; name: string };
  stage: FactoryIdeaStage;
  idea: string | null;
  questions: FactoryIdeaQuestion[] | null;
  answers: FactoryIdeaAnswers;
  srd: {
    body: string;
    status: FactoryDocumentStatus;
    version: number;
    approvedVersion: number;
    approvedAt: string | null;
    reviewNote: string | null;
    approval: { id: string; status: string } | null;
  };
  requirements: Array<{ key: string; title: string; priority: FactoryRequirementPriority; kind: FactoryRequirementKind }>;
  baselineVersion: number;
  jobs: { questions: FactoryGenerationJob | null; srd: FactoryGenerationJob | null; handover: FactoryGenerationJob | null; retrospective: FactoryGenerationJob | null };
  agents: {
    drafter: { id: string; name: string; role: string } | null;
    manager: { id: string; name: string; role: string } | null;
  };
  delivery: { issueId: string; identifier: string | null; status: string | null; tasks: Record<string, number>; total: number } | null;
  /** The latest board approval the manager linked to its delivery task, such as the production release. */
  /** Where agents write the code: the project's primary workspace. Delivery waits for one. */
  workspace: { id: string; name: string; sourceType: string; cwd: string | null; repoUrl: string | null } | null;
  releaseApproval: FactoryIdeaApproval | null;
  /** The manager's delivery workflow, once drafted (older projects were handed over without one). */
  deliveryWorkflow: FactoryDeliveryWorkflow | null;
  /** Hires the manager asked for from its delivery task (Paperclip hire approvals). */
  hireRequests: Array<{ id: string; status: string; name: string | null; role: string | null; decisionNote: string | null; createdAt: string }>;
  /** The manager's retrospective after delivery, with the skill changes it proposes. */
  learning: { body: string; proposals: FactoryLearningProposal[]; warnings: string[]; approval: FactoryIdeaApproval | null } | null;
}

export interface FactoryIdeaApproval {
  id: string;
  status: string;
  title: string | null;
  summary: string | null;
  decisionNote: string | null;
  createdAt: string;
}

export interface FactoryProjectDocument {
  kind: FactoryDocumentKind;
  title: string;
  summary: string;
  body: string;
  status: FactoryDocumentStatus;
  version: number;
  approvalId: string | null;
  approval: { id: string; status: string; decidedAt: string | null } | null;
  reviewNote: string | null;
  approvedVersion: number;
  approvedAt: string | null;
  updatedAt: string | null;
}

export interface FactoryHandoff {
  ready: boolean;
  missing: string[];
  baselineVersion: number;
  srdVersion: number;
  sldVersion: number;
  testPlanVersion: number;
  decisionsVersion: number;
  securityBlocking: number;
  designVersion: number;
}

export interface FactoryWorkflowTemplateOption {
  id: FactoryWorkflowTemplateId;
  name: string;
  description: string;
  suggested: boolean;
}

export interface FactoryCommandCenter {
  projects: FactoryCommandCenterProject[];
  liveRuns: Array<{ id: string; workflowId: string; projectId: string | null; workflowName: string; status: string; startedAt: string }>;
  pendingApprovals: Array<{ id: string; title: string | null; kind: "specification" | "document" | "test_plan" | "decisions" | "security_risk" | "design" | "release" | "production_release" | "lessons" | "hire" | "workflow"; createdAt: string }>;
}

const base = (companyId: string, projectId: string) => `/companies/${companyId}/projects/${projectId}/factory`;

export const factoryProjectsApi = {
  commandCenter: (companyId: string) =>
    api.get<FactoryCommandCenter>(`/companies/${companyId}/factory/command-center`),
  getIntake: (companyId: string, projectId: string) =>
    api.get<FactoryIntake>(`${base(companyId, projectId)}/intake`),
  saveIntake: (companyId: string, projectId: string, answers: FactoryIntakeAnswers) =>
    api.put<FactoryIntake>(`${base(companyId, projectId)}/intake`, { answers }),
  submitIntake: (companyId: string, projectId: string) =>
    api.post<FactoryIntake>(`${base(companyId, projectId)}/intake/submit`, {}),
  getSpec: (companyId: string, projectId: string) =>
    api.get<FactorySpec>(`${base(companyId, projectId)}/spec`),
  createRequirement: (companyId: string, projectId: string, input: CreateFactoryRequirementInput) =>
    api.post<FactoryRequirement>(`${base(companyId, projectId)}/spec/requirements`, input),
  updateRequirement: (companyId: string, projectId: string, requirementId: string, input: UpdateFactoryRequirementInput) =>
    api.patch<FactoryRequirement>(`${base(companyId, projectId)}/spec/requirements/${requirementId}`, input),
  deleteRequirement: (companyId: string, projectId: string, requirementId: string) =>
    api.delete<void>(`${base(companyId, projectId)}/spec/requirements/${requirementId}`),
  submitSpec: (companyId: string, projectId: string) =>
    api.post<FactorySpec>(`${base(companyId, projectId)}/spec/submit`, {}),
  idea: (companyId: string, projectId: string) =>
    api.get<FactoryIdeaState>(`${base(companyId, projectId)}/idea`),
  startIdea: (companyId: string, projectId: string, input: StartFactoryIdeaInput) =>
    api.post<FactoryIdeaState>(`${base(companyId, projectId)}/idea`, input),
  answerIdea: (companyId: string, projectId: string, input: AnswerFactoryIdeaInput) =>
    api.post<FactoryIdeaState>(`${base(companyId, projectId)}/idea/answers`, input),
  reviseIdeaSrd: (companyId: string, projectId: string, input: ReviseFactoryIdeaSrdInput) =>
    api.post<FactoryIdeaState>(`${base(companyId, projectId)}/idea/srd/revise`, input),
  restartHandover: (companyId: string, projectId: string, feedback?: string) =>
    api.post<FactoryIdeaState>(`${base(companyId, projectId)}/idea/handover`, feedback ? { feedback } : {}),
  startDelivery: (companyId: string, projectId: string) =>
    api.post<FactoryIdeaState>(`${base(companyId, projectId)}/idea/delivery/start`, {}),
  workspaceReady: (companyId: string, projectId: string) =>
    api.post<FactoryIdeaState>(`${base(companyId, projectId)}/idea/workspace-ready`, {}),
  srdVersions: (companyId: string, projectId: string) =>
    api.get<FactorySrdVersion[]>(`${base(companyId, projectId)}/idea/srd/versions`),
  restartRetrospective: (companyId: string, projectId: string) =>
    api.post<FactoryIdeaState>(`${base(companyId, projectId)}/idea/retrospective`, {}),
  generation: (companyId: string, projectId: string) =>
    api.get<FactoryGenerationJobs>(`${base(companyId, projectId)}/generation`),
  generateIntakeSpec: (companyId: string, projectId: string, input: StartFactoryIntakeSpecGenerationInput) =>
    api.post<FactoryGenerationJob>(`${base(companyId, projectId)}/generation/intake-spec`, input),
  generateSdlcDocs: (companyId: string, projectId: string, input: StartFactorySdlcGenerationInput) =>
    api.post<FactoryGenerationJob>(`${base(companyId, projectId)}/generation/sdlc-docs`, input),
  documents: (companyId: string, projectId: string) =>
    api.get<FactoryProjectDocument[]>(`${base(companyId, projectId)}/documents`),
  updateDocument: (companyId: string, projectId: string, kind: FactoryDocumentKind, body: string, expectedVersion: number) =>
    api.put<FactoryProjectDocument[]>(`${base(companyId, projectId)}/documents/${kind}`, { body, expectedVersion }),
  submitDocument: (companyId: string, projectId: string, kind: FactoryDocumentKind) =>
    api.post<FactoryProjectDocument[]>(`${base(companyId, projectId)}/documents/${kind}/submit`, {}),
  generateTestPlan: (companyId: string, projectId: string, input: StartFactoryTestPlanGenerationInput) =>
    api.post<FactoryGenerationJob>(`${base(companyId, projectId)}/generation/test-plan`, input),
  tests: (companyId: string, projectId: string) =>
    api.get<FactoryTests>(`${base(companyId, projectId)}/tests`),
  createTestCase: (companyId: string, projectId: string, input: CreateFactoryTestCaseInput) =>
    api.post<FactoryTestCase>(`${base(companyId, projectId)}/tests/cases`, input),
  updateTestCase: (companyId: string, projectId: string, testCaseId: string, input: UpdateFactoryTestCaseInput) =>
    api.patch<FactoryTestCase>(`${base(companyId, projectId)}/tests/cases/${testCaseId}`, input),
  deleteTestCase: (companyId: string, projectId: string, testCaseId: string) =>
    api.delete<void>(`${base(companyId, projectId)}/tests/cases/${testCaseId}`),
  recordTestResult: (companyId: string, projectId: string, testCaseId: string, input: RecordFactoryTestResultInput) =>
    api.post<FactoryTests>(`${base(companyId, projectId)}/tests/cases/${testCaseId}/results`, input),
  submitTestPlan: (companyId: string, projectId: string) =>
    api.post<FactoryTests>(`${base(companyId, projectId)}/tests/submit`, {}),
  generateDecisions: (companyId: string, projectId: string, input: StartFactoryDecisionsGenerationInput) =>
    api.post<FactoryGenerationJob>(`${base(companyId, projectId)}/generation/decisions`, input),
  decisions: (companyId: string, projectId: string) =>
    api.get<FactoryDecisions>(`${base(companyId, projectId)}/decisions`),
  createDecision: (companyId: string, projectId: string, input: CreateFactoryDecisionInput) =>
    api.post<FactoryDecision>(`${base(companyId, projectId)}/decisions`, input),
  updateDecision: (companyId: string, projectId: string, decisionId: string, input: UpdateFactoryDecisionInput) =>
    api.patch<FactoryDecision>(`${base(companyId, projectId)}/decisions/${decisionId}`, input),
  deleteDecision: (companyId: string, projectId: string, decisionId: string) =>
    api.delete<void>(`${base(companyId, projectId)}/decisions/${decisionId}`),
  submitDecisions: (companyId: string, projectId: string) =>
    api.post<FactoryDecisions>(`${base(companyId, projectId)}/decisions/submit`, {}),
  startSecurityReview: (companyId: string, projectId: string, input: StartFactorySecurityReviewInput) =>
    api.post<FactoryGenerationJob>(`${base(companyId, projectId)}/generation/security-review`, input),
  security: (companyId: string, projectId: string) =>
    api.get<FactorySecurity>(`${base(companyId, projectId)}/security`),
  createSecurityFinding: (companyId: string, projectId: string, input: CreateFactorySecurityFindingInput) =>
    api.post<FactorySecurityFinding>(`${base(companyId, projectId)}/security/findings`, input),
  updateSecurityFinding: (companyId: string, projectId: string, findingId: string, input: UpdateFactorySecurityFindingInput) =>
    api.patch<FactorySecurityFinding>(`${base(companyId, projectId)}/security/findings/${findingId}`, input),
  changeSecurityStatus: (companyId: string, projectId: string, findingId: string, input: ChangeFactorySecurityStatusInput) =>
    api.post<FactorySecurity>(`${base(companyId, projectId)}/security/findings/${findingId}/status`, input),
  addSecurityEvidence: (companyId: string, projectId: string, findingId: string, input: AddFactorySecurityEvidenceInput) =>
    api.post<FactorySecurity>(`${base(companyId, projectId)}/security/findings/${findingId}/evidence`, input),
  requestSecurityFix: (companyId: string, projectId: string, findingId: string) =>
    api.post<FactorySecurity>(`${base(companyId, projectId)}/security/findings/${findingId}/fix`, {}),
  requestBlockingSecurityFixes: (companyId: string, projectId: string) =>
    api.post<FactorySecurity & { sent: number }>(`${base(companyId, projectId)}/security/fix-blocking`, {}),
  requestSecurityRiskAcceptance: (companyId: string, projectId: string, findingId: string, input: RequestFactorySecurityRiskAcceptanceInput) =>
    api.post<FactorySecurity>(`${base(companyId, projectId)}/security/findings/${findingId}/accept-risk`, input),
  generateDesignBrief: (companyId: string, projectId: string, input: StartFactoryDesignBriefGenerationInput) =>
    api.post<FactoryGenerationJob>(`${base(companyId, projectId)}/generation/design-brief`, input),
  design: (companyId: string, projectId: string) =>
    api.get<FactoryDesign>(`${base(companyId, projectId)}/design`),
  updateDesignBrief: (companyId: string, projectId: string, body: string, expectedVersion: number) =>
    api.put<FactoryDesign>(`${base(companyId, projectId)}/design/brief`, { body, expectedVersion }),
  createDesignArtifact: (companyId: string, projectId: string, input: CreateFactoryDesignArtifactInput) =>
    api.post<FactoryDesign>(`${base(companyId, projectId)}/design/artifacts`, input),
  updateDesignArtifact: (companyId: string, projectId: string, artifactId: string, input: UpdateFactoryDesignArtifactInput) =>
    api.patch<FactoryDesign>(`${base(companyId, projectId)}/design/artifacts/${artifactId}`, input),
  deleteDesignArtifact: (companyId: string, projectId: string, artifactId: string) =>
    api.delete<FactoryDesign>(`${base(companyId, projectId)}/design/artifacts/${artifactId}`),
  addDesignArtifactVersion: (companyId: string, projectId: string, artifactId: string, input: AddFactoryDesignArtifactVersionInput) =>
    api.post<FactoryDesign>(`${base(companyId, projectId)}/design/artifacts/${artifactId}/versions`, input),
  submitDesign: (companyId: string, projectId: string) =>
    api.post<FactoryDesign>(`${base(companyId, projectId)}/design/submit`, {}),
  release: (companyId: string, projectId: string) =>
    api.get<FactoryRelease>(`${base(companyId, projectId)}/release`),
  submitRelease: (companyId: string, projectId: string, input: CreateFactoryReleaseInput) =>
    api.post<FactoryRelease>(`${base(companyId, projectId)}/releases`, input),
  handoff: (companyId: string, projectId: string) =>
    api.get<FactoryHandoff>(`${base(companyId, projectId)}/handoff`),
  workflowTemplates: (companyId: string, projectId: string) =>
    api.get<FactoryWorkflowTemplateOption[]>(`${base(companyId, projectId)}/workflow-templates`),
  workflows: (companyId: string, projectId: string) =>
    api.get<FactoryWorkflowListItem[]>(`/companies/${companyId}/factory-workflows?projectId=${projectId}`),
  createWorkflow: (companyId: string, projectId: string, input: CreateFactoryProjectWorkflowInput) =>
    api.post<PersistedFactoryWorkflow>(`${base(companyId, projectId)}/workflows`, input),
};

/** Per-question issues from a rejected intake save or submit, when the server sent them. */
export function factoryIntakeIssuesFromError(error: unknown): FactoryIntakeIssue[] {
  if (!(error instanceof ApiError) || typeof error.body !== "object" || error.body === null) return [];
  const details = (error.body as { details?: { issues?: unknown } }).details;
  return Array.isArray(details?.issues) ? details.issues as FactoryIntakeIssue[] : [];
}
