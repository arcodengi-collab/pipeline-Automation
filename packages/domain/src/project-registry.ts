import {
  isReservedPilotId,
  validateCanonicalRelativePath,
  validateCommitSha,
  validateIsoTimestamp,
  validateProjectId,
  validateRepositoryUrl,
  validateSha256Digest
} from "./identifiers.js";
import { err, ok, type Result, type ValidationIssue } from "./result.js";

export const LANGUAGE_PROFILES = ["typescript-node", "rust"] as const;
export type LanguageProfile = (typeof LANGUAGE_PROFILES)[number];

export type ProjectKind = "synthetic" | "pilot";

export interface PilotDecisionAuthorization {
  readonly decisionId: "D05";
  readonly ownerIdentity: string;
  readonly decisionDigest: string;
  readonly ratifiedAtIso: string;
}

export interface ProjectRegistrationInput {
  readonly projectId: string;
  readonly kind: ProjectKind;
  readonly repositoryUrl: string;
  readonly immutableBaseCommit: string;
  readonly languageProfile: LanguageProfile;
  readonly protectedPaths: readonly string[];
  readonly trustedRunnerDigest: string;
  readonly policyDigest: string;
  readonly registeredByOwner: string;
  readonly registeredAtIso: string;
  readonly pilotAuthorization?: PilotDecisionAuthorization;
}

export interface ProjectRegistration {
  readonly projectId: string;
  readonly kind: ProjectKind;
  readonly repositoryUrl: string;
  readonly immutableBaseCommit: string;
  readonly languageProfile: LanguageProfile;
  readonly protectedPaths: readonly string[];
  readonly trustedRunnerDigest: string;
  readonly policyDigest: string;
  readonly registeredByOwner: string;
  readonly registeredAtIso: string;
  readonly pilotAuthorization?: PilotDecisionAuthorization;
}

export const PLATFORM_PROTECTED_ROOTS: readonly string[] = [
  "AGENTS.md",
  "SYSTEM_CONSTITUTION.md",
  "docs/SYSTEM_SPEC.md",
  "policies",
  "rules",
  "verification",
  "workflows"
];

export function validateProjectRegistration(
  input: ProjectRegistrationInput
): Result<ProjectRegistration> {
  const issues: ValidationIssue[] = [];

  const projectIdResult = validateProjectId(input.projectId, "projectId");
  if (!projectIdResult.ok) {
    issues.push(...projectIdResult.error);
  }

  if (input.kind !== "synthetic" && input.kind !== "pilot") {
    issues.push({
      code: "INVALID_PROJECT_KIND",
      field: "kind",
      message: "Project kind must be 'synthetic' or 'pilot'."
    });
  }

  if (input.kind === "synthetic" && isReservedPilotId(input.projectId)) {
    issues.push({
      code: "RESERVED_PILOT_ID_BLOCKED",
      field: "projectId",
      message: "Pilot identifiers remain blocked until ratified under D05 with kind='pilot'."
    });
  }

  if (input.kind === "pilot") {
    if (input.pilotAuthorization === undefined) {
      issues.push({
        code: "PILOT_AUTHORIZATION_REQUIRED",
        field: "pilotAuthorization",
        message: "Pilot bindings require explicit owner ratification under decision D05."
      });
    } else {
      if (input.pilotAuthorization.decisionId !== "D05") {
        issues.push({
          code: "INVALID_PILOT_DECISION_ID",
          field: "pilotAuthorization.decisionId",
          message: "Pilot authorization must reference decision D05."
        });
      }
      if (input.pilotAuthorization.ownerIdentity.trim().length === 0) {
        issues.push({
          code: "EMPTY_OWNER_IDENTITY",
          field: "pilotAuthorization.ownerIdentity",
          message: "Pilot authorization ownerIdentity must be non-empty."
        });
      }
      const d05DigestCheck = validateSha256Digest(
        input.pilotAuthorization.decisionDigest,
        "pilotAuthorization.decisionDigest"
      );
      if (!d05DigestCheck.ok) {
        issues.push(...d05DigestCheck.error);
      }
      const d05TimeCheck = validateIsoTimestamp(
        input.pilotAuthorization.ratifiedAtIso,
        "pilotAuthorization.ratifiedAtIso"
      );
      if (!d05TimeCheck.ok) {
        issues.push(...d05TimeCheck.error);
      }
    }
  }

  const repoResult = validateRepositoryUrl(input.repositoryUrl, "repositoryUrl");
  if (!repoResult.ok) {
    issues.push(...repoResult.error);
  }

  const commitResult = validateCommitSha(input.immutableBaseCommit, "immutableBaseCommit");
  if (!commitResult.ok) {
    issues.push(...commitResult.error);
  }

  if (!LANGUAGE_PROFILES.includes(input.languageProfile)) {
    issues.push({
      code: "UNSUPPORTED_LANGUAGE_PROFILE",
      field: "languageProfile",
      message: "Language profile is not in the approved platform list."
    });
  }

  if (input.protectedPaths.length === 0) {
    issues.push({
      code: "EMPTY_PROTECTED_PATHS",
      field: "protectedPaths",
      message: "At least one project-protected path is required."
    });
  }

  const normalizedProtectedSet = new Set<string>();
  for (let idx = 0; idx < input.protectedPaths.length; idx += 1) {
    const candidatePath = input.protectedPaths[idx];
    if (candidatePath === undefined) {
      continue;
    }
    const pathResult = validateCanonicalRelativePath(candidatePath, `protectedPaths[${idx}]`);
    if (!pathResult.ok) {
      issues.push(pathResult.error);
    } else if (normalizedProtectedSet.has(pathResult.value)) {
      issues.push({
        code: "DUPLICATE_PROTECTED_PATH",
        field: `protectedPaths[${idx}]`,
        message: `Duplicate protected path '${pathResult.value}'.`
      });
    } else {
      normalizedProtectedSet.add(pathResult.value);
    }
  }

  const runnerDigestResult = validateSha256Digest(
    input.trustedRunnerDigest,
    "trustedRunnerDigest"
  );
  if (!runnerDigestResult.ok) {
    issues.push(...runnerDigestResult.error);
  }

  const policyDigestResult = validateSha256Digest(input.policyDigest, "policyDigest");
  if (!policyDigestResult.ok) {
    issues.push(...policyDigestResult.error);
  }

  if (input.registeredByOwner.trim().length === 0) {
    issues.push({
      code: "EMPTY_REGISTERED_BY_OWNER",
      field: "registeredByOwner",
      message: "registeredByOwner must identify the approving human owner."
    });
  }

  const timestampResult = validateIsoTimestamp(input.registeredAtIso, "registeredAtIso");
  if (!timestampResult.ok) {
    issues.push(...timestampResult.error);
  }

  if (issues.length > 0) {
    return err(issues);
  }

  const frozenPaths = Object.freeze(Array.from(normalizedProtectedSet).sort());
  const registration: ProjectRegistration =
    input.pilotAuthorization !== undefined
      ? Object.freeze({
          projectId: input.projectId,
          kind: input.kind,
          repositoryUrl: input.repositoryUrl,
          immutableBaseCommit: input.immutableBaseCommit,
          languageProfile: input.languageProfile,
          protectedPaths: frozenPaths,
          trustedRunnerDigest: input.trustedRunnerDigest,
          policyDigest: input.policyDigest,
          registeredByOwner: input.registeredByOwner.trim(),
          registeredAtIso: input.registeredAtIso,
          pilotAuthorization: Object.freeze({ ...input.pilotAuthorization })
        })
      : Object.freeze({
          projectId: input.projectId,
          kind: input.kind,
          repositoryUrl: input.repositoryUrl,
          immutableBaseCommit: input.immutableBaseCommit,
          languageProfile: input.languageProfile,
          protectedPaths: frozenPaths,
          trustedRunnerDigest: input.trustedRunnerDigest,
          policyDigest: input.policyDigest,
          registeredByOwner: input.registeredByOwner.trim(),
          registeredAtIso: input.registeredAtIso
        });

  return ok(registration);
}

export class ProjectRegistry {
  private readonly byId: ReadonlyMap<string, ProjectRegistration>;
  private readonly byRepoUrl: ReadonlyMap<string, string>;

  private constructor(
    byId: ReadonlyMap<string, ProjectRegistration>,
    byRepoUrl: ReadonlyMap<string, string>
  ) {
    this.byId = byId;
    this.byRepoUrl = byRepoUrl;
  }

  public static empty(): ProjectRegistry {
    return new ProjectRegistry(new Map(), new Map());
  }

  public register(input: ProjectRegistrationInput): Result<{
    readonly registry: ProjectRegistry;
    readonly registration: ProjectRegistration;
  }> {
    const validated = validateProjectRegistration(input);
    if (!validated.ok) {
      return validated;
    }

    const registration = validated.value;
    if (this.byId.has(registration.projectId)) {
      return err([
        {
          code: "DUPLICATE_PROJECT_ID",
          field: "projectId",
          message: `Project '${registration.projectId}' is already registered.`
        }
      ]);
    }

    const existingOwnerProject = this.byRepoUrl.get(registration.repositoryUrl);
    if (existingOwnerProject !== undefined) {
      return err([
        {
          code: "DUPLICATE_REPOSITORY_URL",
          field: "repositoryUrl",
          message: `Repository '${registration.repositoryUrl}' is already bound to '${existingOwnerProject}'.`
        }
      ]);
    }

    const nextById = new Map(this.byId);
    nextById.set(registration.projectId, registration);

    const nextByRepo = new Map(this.byRepoUrl);
    nextByRepo.set(registration.repositoryUrl, registration.projectId);

    return ok({
      registry: new ProjectRegistry(nextById, nextByRepo),
      registration
    });
  }

  public get(projectId: string): ProjectRegistration | undefined {
    return this.byId.get(projectId);
  }

  public list(): readonly ProjectRegistration[] {
    return Array.from(this.byId.values()).sort((a, b) =>
      a.projectId.localeCompare(b.projectId)
    );
  }
}
