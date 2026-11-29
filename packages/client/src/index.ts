import {
  AGENT_ROLES,
  CONTRACT_SCHEMA_VERSION,
  MANDATORY_PIPELINE_STAGES,
  ORDERED_GATEKEEPER_CHECKS,
  parseRegisterProjectCommand,
  type AgentRole,
  type ControlPlaneSnapshotDto,
  type GatekeeperCheckKind,
  type LockTaskContractCommand,
  type PipelineStage,
  type ProjectRegistrationInput,
  type ProjectSummaryDto,
  type RegisterProjectCommand,
  type Result,
  type TaskContractInput,
  type ValidationIssue
} from "@pipeline-ar/contracts";

export {
  AGENT_ROLES,
  CONTRACT_SCHEMA_VERSION,
  MANDATORY_PIPELINE_STAGES,
  ORDERED_GATEKEEPER_CHECKS,
  type AgentRole,
  type ControlPlaneSnapshotDto,
  type GatekeeperCheckKind,
  type LockTaskContractCommand,
  type PipelineStage,
  type ProjectRegistrationInput,
  type ProjectSummaryDto,
  type RegisterProjectCommand,
  type Result,
  type TaskContractInput,
  type ValidationIssue
};

export interface ControlPlaneTransport {
  readonly submitRegisterProject: (
    command: RegisterProjectCommand
  ) => Result<ProjectSummaryDto>;
  readonly readSnapshot: () => ControlPlaneSnapshotDto;
}

export function createRegisterProjectCommand(
  idempotencyKey: string,
  payload: ProjectRegistrationInput
): Result<RegisterProjectCommand> {
  return parseRegisterProjectCommand({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    commandType: "RegisterProject",
    idempotencyKey,
    payload
  });
}

export function createLockTaskContractCommand(
  idempotencyKey: string,
  payload: TaskContractInput
): LockTaskContractCommand {
  return Object.freeze({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    commandType: "LockTaskContract",
    idempotencyKey,
    payload
  });
}
