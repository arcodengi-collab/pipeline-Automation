import {
  AGENT_ROLES,
  LANGUAGE_PROFILES,
  MANDATORY_PIPELINE_STAGES,
  ORDERED_GATEKEEPER_CHECKS,
  RISK_LEVELS,
  err,
  ok,
  validateProjectRegistration,
  type AgentRole,
  type GatekeeperCheckKind,
  type LanguageProfile,
  type LifecycleState,
  type LockedTaskContract,
  type PilotDecisionAuthorization,
  type PipelineStage,
  type ProjectKind,
  type ProjectRegistration,
  type ProjectRegistrationInput,
  type Result,
  type RiskLevel,
  type TaskContractInput,
  type ValidationIssue
} from "@pipeline-ar/domain";

export const CONTRACT_SCHEMA_VERSION = "1.0.0" as const;

export {
  AGENT_ROLES,
  LANGUAGE_PROFILES,
  MANDATORY_PIPELINE_STAGES,
  ORDERED_GATEKEEPER_CHECKS,
  RISK_LEVELS,
  err,
  ok,
  type AgentRole,
  type GatekeeperCheckKind,
  type LanguageProfile,
  type LifecycleState,
  type LockedTaskContract,
  type PilotDecisionAuthorization,
  type PipelineStage,
  type ProjectKind,
  type ProjectRegistration,
  type ProjectRegistrationInput,
  type Result,
  type RiskLevel,
  type TaskContractInput,
  type ValidationIssue
};

export interface RegisterProjectCommand {
  readonly schemaVersion: typeof CONTRACT_SCHEMA_VERSION;
  readonly commandType: "RegisterProject";
  readonly idempotencyKey: string;
  readonly payload: ProjectRegistrationInput;
}

export interface LockTaskContractCommand {
  readonly schemaVersion: typeof CONTRACT_SCHEMA_VERSION;
  readonly commandType: "LockTaskContract";
  readonly idempotencyKey: string;
  readonly payload: TaskContractInput;
}

export interface ProjectSummaryDto {
  readonly projectId: string;
  readonly kind: ProjectKind;
  readonly languageProfile: LanguageProfile;
  readonly immutableBaseCommit: string;
  readonly policyDigest: string;
  readonly trustedRunnerDigest: string;
}

export interface ControlPlaneSnapshotDto {
  readonly schemaVersion: typeof CONTRACT_SCHEMA_VERSION;
  readonly schemaMigrationVersion: number;
  readonly emergencyStopActive: boolean;
  readonly projects: readonly ProjectSummaryDto[];
  readonly lockedTaskCount: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(
  record: Record<string, unknown>,
  key: string,
  issues: ValidationIssue[]
): string | undefined {
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    issues.push({
      code: "INVALID_STRING_FIELD",
      field: key,
      message: `Field '${key}' must be a non-empty string.`
    });
    return undefined;
  }
  return value;
}

function readStringArrayField(
  record: Record<string, unknown>,
  key: string,
  issues: ValidationIssue[]
): readonly string[] | undefined {
  const value = record[key];
  if (!Array.isArray(value)) {
    issues.push({
      code: "INVALID_ARRAY_FIELD",
      field: key,
      message: `Field '${key}' must be an array of strings.`
    });
    return undefined;
  }
  const result: string[] = [];
  for (let idx = 0; idx < value.length; idx += 1) {
    const item: unknown = value[idx];
    if (typeof item !== "string") {
      issues.push({
        code: "INVALID_ARRAY_ELEMENT",
        field: `${key}[${idx}]`,
        message: "Array element must be a string."
      });
    } else {
      result.push(item);
    }
  }
  return result;
}

export function parseRegisterProjectCommand(
  raw: unknown
): Result<RegisterProjectCommand> {
  if (!isPlainRecord(raw)) {
    return err([
      {
        code: "INVALID_ENVELOPE",
        field: "root",
        message: "Command envelope must be a plain JSON object."
      }
    ]);
  }

  const issues: ValidationIssue[] = [];
  if (raw["schemaVersion"] !== CONTRACT_SCHEMA_VERSION) {
    issues.push({
      code: "UNSUPPORTED_SCHEMA_VERSION",
      field: "schemaVersion",
      message: `Expected schemaVersion '${CONTRACT_SCHEMA_VERSION}'.`
    });
  }
  if (raw["commandType"] !== "RegisterProject") {
    issues.push({
      code: "UNEXPECTED_COMMAND_TYPE",
      field: "commandType",
      message: "Expected commandType 'RegisterProject'."
    });
  }
  const idempotencyKey = readStringField(raw, "idempotencyKey", issues);
  const payloadRaw = raw["payload"];
  if (!isPlainRecord(payloadRaw)) {
    issues.push({
      code: "INVALID_PAYLOAD",
      field: "payload",
      message: "Command payload must be a plain JSON object."
    });
    return err(issues);
  }

  const projectId = readStringField(payloadRaw, "projectId", issues);
  const kindRaw = readStringField(payloadRaw, "kind", issues);
  const repositoryUrl = readStringField(payloadRaw, "repositoryUrl", issues);
  const immutableBaseCommit = readStringField(payloadRaw, "immutableBaseCommit", issues);
  const languageProfileRaw = readStringField(payloadRaw, "languageProfile", issues);
  const protectedPaths = readStringArrayField(payloadRaw, "protectedPaths", issues);
  const trustedRunnerDigest = readStringField(payloadRaw, "trustedRunnerDigest", issues);
  const policyDigest = readStringField(payloadRaw, "policyDigest", issues);
  const registeredByOwner = readStringField(payloadRaw, "registeredByOwner", issues);
  const registeredAtIso = readStringField(payloadRaw, "registeredAtIso", issues);

  let kind: ProjectKind | undefined;
  if (kindRaw === "synthetic" || kindRaw === "pilot") {
    kind = kindRaw;
  } else if (kindRaw !== undefined) {
    issues.push({
      code: "INVALID_PROJECT_KIND",
      field: "payload.kind",
      message: "Project kind must be 'synthetic' or 'pilot'."
    });
  }

  let languageProfile: LanguageProfile | undefined;
  if (languageProfileRaw === "typescript-node" || languageProfileRaw === "rust") {
    languageProfile = languageProfileRaw;
  } else if (languageProfileRaw !== undefined) {
    issues.push({
      code: "UNSUPPORTED_LANGUAGE_PROFILE",
      field: "payload.languageProfile",
      message: "Unsupported languageProfile."
    });
  }

  let pilotAuthorization: PilotDecisionAuthorization | undefined;
  if (payloadRaw["pilotAuthorization"] !== undefined) {
    const authRaw = payloadRaw["pilotAuthorization"];
    if (!isPlainRecord(authRaw)) {
      issues.push({
        code: "INVALID_PILOT_AUTHORIZATION",
        field: "payload.pilotAuthorization",
        message: "pilotAuthorization must be an object."
      });
    } else {
      const decisionId = authRaw["decisionId"];
      const ownerIdentity = readStringField(authRaw, "ownerIdentity", issues);
      const decisionDigest = readStringField(authRaw, "decisionDigest", issues);
      const ratifiedAtIso = readStringField(authRaw, "ratifiedAtIso", issues);
      if (decisionId !== "D05") {
        issues.push({
          code: "INVALID_PILOT_DECISION_ID",
          field: "payload.pilotAuthorization.decisionId",
          message: "pilotAuthorization.decisionId must equal 'D05'."
        });
      } else if (
        ownerIdentity !== undefined &&
        decisionDigest !== undefined &&
        ratifiedAtIso !== undefined
      ) {
        pilotAuthorization = {
          decisionId: "D05",
          ownerIdentity,
          decisionDigest,
          ratifiedAtIso
        };
      }
    }
  }

  if (
    issues.length > 0 ||
    idempotencyKey === undefined ||
    projectId === undefined ||
    kind === undefined ||
    repositoryUrl === undefined ||
    immutableBaseCommit === undefined ||
    languageProfile === undefined ||
    protectedPaths === undefined ||
    trustedRunnerDigest === undefined ||
    policyDigest === undefined ||
    registeredByOwner === undefined ||
    registeredAtIso === undefined
  ) {
    return err(issues);
  }

  const candidatePayload: ProjectRegistrationInput =
    pilotAuthorization !== undefined
      ? {
          projectId,
          kind,
          repositoryUrl,
          immutableBaseCommit,
          languageProfile,
          protectedPaths,
          trustedRunnerDigest,
          policyDigest,
          registeredByOwner,
          registeredAtIso,
          pilotAuthorization
        }
      : {
          projectId,
          kind,
          repositoryUrl,
          immutableBaseCommit,
          languageProfile,
          protectedPaths,
          trustedRunnerDigest,
          policyDigest,
          registeredByOwner,
          registeredAtIso
        };

  const domainValidation = validateProjectRegistration(candidatePayload);
  if (!domainValidation.ok) {
    return err(domainValidation.error);
  }

  return ok({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    commandType: "RegisterProject",
    idempotencyKey,
    payload: domainValidation.value
  });
}
