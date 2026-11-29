import {
  AGENT_ROLES,
  MANDATORY_PIPELINE_STAGES,
  ORDERED_GATEKEEPER_CHECKS,
  type AgentRole,
  type ControlPlaneSnapshotDto,
  type GatekeeperCheckKind,
  type PipelineStage,
  type ProjectSummaryDto
} from "@pipeline-ar/client";

export const CONTROL_CENTER_SURFACES = [
  "Overview",
  "ProjectManagement",
  "WorkflowEditor",
  "AgentManagement",
  "TaskQueue",
  "LiveExecutionLogs",
  "GuardrailViolations",
  "VerificationArtifacts",
  "MemoryManagement",
  "SkillRegistry",
  "ApprovalCenter",
  "CostTracking",
  "ResourceMonitoring",
  "Settings",
  "EmergencyStop"
] as const;

export type ControlCenterSurface = (typeof CONTROL_CENTER_SURFACES)[number];

export interface OverviewViewModel {
  readonly activeSurface: ControlCenterSurface;
  readonly surfaces: readonly ControlCenterSurface[];
  readonly mandatoryPipelineStages: readonly PipelineStage[];
  readonly gatekeeperChecks: readonly GatekeeperCheckKind[];
  readonly configuredRoles: readonly AgentRole[];
  readonly emergencyStopActive: boolean;
  readonly registeredProjects: readonly ProjectSummaryDto[];
  readonly lockedTaskCount: number;
}

export function deriveOverviewViewModel(
  snapshot: ControlPlaneSnapshotDto,
  activeSurface: ControlCenterSurface = "Overview"
): OverviewViewModel {
  return Object.freeze({
    activeSurface,
    surfaces: CONTROL_CENTER_SURFACES,
    mandatoryPipelineStages: MANDATORY_PIPELINE_STAGES,
    gatekeeperChecks: ORDERED_GATEKEEPER_CHECKS,
    configuredRoles: AGENT_ROLES,
    emergencyStopActive: snapshot.emergencyStopActive,
    registeredProjects: snapshot.projects,
    lockedTaskCount: snapshot.lockedTaskCount
  });
}
