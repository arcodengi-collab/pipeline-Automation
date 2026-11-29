import { err, ok, type Result, type ValidationIssue } from "./result.js";

export const AGENT_ROLES = [
  "Supervisor",
  "Planner",
  "Worker",
  "Verifier",
  "SkillBuilder"
] as const;

export type AgentRole = (typeof AGENT_ROLES)[number];

export const ORDERED_GATEKEEPER_CHECKS = [
  "FilesystemScope",
  "ProtectedFileIntegrity",
  "CustomAstRules",
  "ArchitectureBoundaries",
  "Typecheck",
  "SecurityScanning",
  "BuildVerification",
  "RequiredDeterministicTests"
] as const;

export type GatekeeperCheckKind = (typeof ORDERED_GATEKEEPER_CHECKS)[number];

export const MANDATORY_PIPELINE_STAGES = [
  "Objective",
  "Supervisor",
  "ContextBuilder",
  "Planner",
  "PlanValidation",
  "TaskQueue",
  "IsolatedWorker",
  "Gatekeeper",
  "IndependentVerifier",
  "IntegrationGate",
  "EvidenceGeneration",
  "PullRequest",
  "RiskApproval",
  "MergeAndStaging",
  "ProductionAuthorization",
  "MonitoringRecovery",
  "KnowledgeAnalysis"
] as const;

export type PipelineStage = (typeof MANDATORY_PIPELINE_STAGES)[number];
export type LifecycleState = PipelineStage | "Completed";

export const INTERRUPTION_STATES = [
  "Active",
  "Checkpointed",
  "Halted",
  "Stopped",
  "Revalidation"
] as const;

export type InterruptionState = (typeof INTERRUPTION_STATES)[number];

export type LifecycleActor = "Orchestrator" | AgentRole | "HumanOwner";

export interface TransitionRequest {
  readonly actor: LifecycleActor;
  readonly currentState: LifecycleState;
  readonly targetState: LifecycleState;
  readonly expectedRevision: number;
  readonly actualRevision: number;
  readonly completedStages: readonly PipelineStage[];
  readonly hasOpenIncident: boolean;
}

export function validateLifecycleTransition(
  request: TransitionRequest
): Result<{ readonly nextState: LifecycleState; readonly nextRevision: number }> {
  const issues: ValidationIssue[] = [];

  if (request.actor !== "Orchestrator") {
    issues.push({
      code: "UNAUTHORIZED_LIFECYCLE_WRITER",
      field: "actor",
      message: "Only the deterministic Orchestrator may commit lifecycle state transitions."
    });
  }

  if (
    !Number.isInteger(request.expectedRevision) ||
    request.expectedRevision < 1 ||
    request.expectedRevision !== request.actualRevision
  ) {
    issues.push({
      code: "REVISION_CONFLICT",
      field: "expectedRevision",
      message: "Expected revision does not match persisted task revision."
    });
  }

  if (request.currentState === "Completed") {
    issues.push({
      code: "TERMINAL_STATE_IMMUTABLE",
      field: "currentState",
      message: "Completed tasks cannot transition further."
    });
    return err(issues);
  }

  const currentIndex = MANDATORY_PIPELINE_STAGES.indexOf(request.currentState);
  if (request.targetState === "Completed") {
    if (request.currentState !== "KnowledgeAnalysis") {
      issues.push({
        code: "BYPASS_PROHIBITED",
        field: "targetState",
        message: "Completed can only be reached immediately after KnowledgeAnalysis."
      });
    }
    if (request.hasOpenIncident) {
      issues.push({
        code: "OPEN_INCIDENT_BLOCKS_COMPLETION",
        field: "hasOpenIncident",
        message: "Open incidents block task completion."
      });
    }
    for (const stage of MANDATORY_PIPELINE_STAGES) {
      if (!request.completedStages.includes(stage)) {
        issues.push({
          code: "MISSING_PREDECESSOR_RECEIPT",
          field: "completedStages",
          message: `Missing verified stage receipt for ${stage}.`
        });
      }
    }
  } else {
    const targetIndex = MANDATORY_PIPELINE_STAGES.indexOf(request.targetState);
    if (targetIndex !== currentIndex + 1) {
      issues.push({
        code: "NON_SEQUENTIAL_STAGE_TRANSITION",
        field: "targetState",
        message: "Workflow transitions must advance strictly one mandatory stage at a time."
      });
    }
    for (let idx = 0; idx <= currentIndex; idx += 1) {
      const requiredStage = MANDATORY_PIPELINE_STAGES[idx];
      if (requiredStage !== undefined && !request.completedStages.includes(requiredStage)) {
        issues.push({
          code: "MISSING_PREDECESSOR_RECEIPT",
          field: "completedStages",
          message: `Missing verified stage receipt for ${requiredStage}.`
        });
      }
    }
  }

  if (issues.length > 0) {
    return err(issues);
  }

  return ok({
    nextState: request.targetState,
    nextRevision: request.actualRevision + 1
  });
}
