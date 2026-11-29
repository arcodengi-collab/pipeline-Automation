import {
  pathsOverlap,
  validateCanonicalRelativePath,
  validateCommitSha,
  validateProjectId,
  validateSha256Digest,
  validateTaskId
} from "./identifiers.js";
import {
  PLATFORM_PROTECTED_ROOTS,
  type ProjectRegistry
} from "./project-registry.js";
import { err, ok, type Result, type ValidationIssue } from "./result.js";

export const RISK_LEVELS = ["low", "medium", "high", "critical"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const MAX_BOUNDED_RETRIES = 5;

export interface RootCauseHypothesis {
  readonly mechanism: string;
  readonly observableFailure: string;
  readonly falsifiableTest: string;
}

export interface ResourceBudget {
  readonly cpuCores: number;
  readonly memoryMb: number;
  readonly diskMb: number;
  readonly maxProcesses: number;
  readonly maxTokens: number;
  readonly maxCostUsd: number;
  readonly maxWallTimeMs: number;
}

export interface PolicyBinding {
  readonly version: string;
  readonly policyDigest: string;
  readonly constitutionDigest: string;
  readonly statechartDigest: string;
  readonly runnerDigest: string;
}

export interface TaskContractInput {
  readonly taskId: string;
  readonly projectId: string;
  readonly objective: string;
  readonly baseCommit: string;
  readonly dependencies: readonly string[];
  readonly allowedFiles: readonly string[];
  readonly protectedFiles: readonly string[];
  readonly rootCauseHypothesis: RootCauseHypothesis;
  readonly acceptanceCriteria: readonly string[];
  readonly requiredTests: readonly string[];
  readonly requiredArtifacts: readonly string[];
  readonly riskLevel: RiskLevel;
  readonly resourceBudget: ResourceBudget;
  readonly executionTimeoutMs: number;
  readonly retryLimit: number;
  readonly policyVersion: PolicyBinding;
}

export interface LockedTaskContract extends TaskContractInput {
  readonly effectiveProtectedFiles: readonly string[];
  readonly revision: number;
}

function validateNonEmptyStringList(
  values: readonly string[],
  field: string,
  allowEmpty: boolean
): Result<readonly string[]> {
  const issues: ValidationIssue[] = [];
  if (!allowEmpty && values.length === 0) {
    return err([
      {
        code: "EMPTY_REQUIRED_LIST",
        field,
        message: `${field} must contain at least one entry.`
      }
    ]);
  }
  const seen = new Set<string>();
  for (let idx = 0; idx < values.length; idx += 1) {
    const item = values[idx];
    if (item === undefined || item.trim().length === 0) {
      issues.push({
        code: "EMPTY_LIST_ITEM",
        field: `${field}[${idx}]`,
        message: "Entry must be a non-empty string."
      });
    } else if (seen.has(item.trim())) {
      issues.push({
        code: "DUPLICATE_LIST_ITEM",
        field: `${field}[${idx}]`,
        message: `Duplicate entry '${item.trim()}'.`
      });
    } else {
      seen.add(item.trim());
    }
  }
  if (issues.length > 0) {
    return err(issues);
  }
  return ok(Object.freeze(Array.from(seen).sort()));
}

function validatePositiveFinite(value: number, field: string): ValidationIssue | undefined {
  if (!Number.isFinite(value) || value <= 0) {
    return {
      code: "INVALID_RESOURCE_BOUND",
      field,
      message: `${field} must be a finite number greater than zero.`
    };
  }
  return undefined;
}

const UNREADABLE_CONTRACT_VALUE = Symbol("unreadable contract value");

interface ContractReader {
  string(key: string): string;
  number(key: string): number;
  strings(key: string): readonly string[];
  object(key: string): ContractReader;
}

function readContractObject(input: unknown, prefix: string, issues: ValidationIssue[]): ContractReader {
  const fieldPath = (key: string): string => prefix ? prefix + "." + key : key;
  const wrongType = (field: string, expected: string): void => {
    issues.push({ code: "INVALID_CONTRACT_FIELD_TYPE", field, message: "Expected " + expected + "." });
  };
  const unreadable = (field: string): void => {
    issues.push({ code: "UNREADABLE_CONTRACT_FIELD", field, message: "The task contract field could not be read." });
  };

  let object: object | undefined;
  if (input !== UNREADABLE_CONTRACT_VALUE) {
    try {
      if (input === null || typeof input !== "object" || Array.isArray(input)) {
        wrongType(prefix || "root", "an object");
      } else {
        object = input;
      }
    } catch {
      unreadable(prefix || "root");
    }
  }

  const read = (key: string): unknown => {
    if (object === undefined) {
      return UNREADABLE_CONTRACT_VALUE;
    }
    const field = fieldPath(key);
    try {
      if (Reflect.has(object, key)) {
        return Reflect.get(object, key);
      }
      issues.push({ code: "MISSING_CONTRACT_FIELD", field, message: "Required task contract field is missing." });
    } catch {
      unreadable(field);
    }
    return UNREADABLE_CONTRACT_VALUE;
  };

  return {
    string(key) {
      const value = read(key);
      if (typeof value === "string") {
        return value;
      }
      if (value !== UNREADABLE_CONTRACT_VALUE) {
        wrongType(fieldPath(key), "a string");
      }
      return "";
    },
    number(key) {
      const value = read(key);
      if (typeof value === "number") {
        return value;
      }
      if (value !== UNREADABLE_CONTRACT_VALUE) {
        wrongType(fieldPath(key), "a number");
      }
      return 0;
    },
    strings(key) {
      const value = read(key);
      const field = fieldPath(key);
      if (value === UNREADABLE_CONTRACT_VALUE) {
        return [];
      }
      try {
        if (!Array.isArray(value)) {
          wrongType(field, "an array of strings");
          return [];
        }
        const length: unknown = Reflect.get(value, "length");
        if (typeof length !== "number" || !Number.isInteger(length) || length < 0 || length > 0xffffffff) {
          wrongType(field + ".length", "a valid array length");
          return [];
        }
        const items: string[] = [];
        for (let index = 0; index < length; index += 1) {
          const itemField = field + "[" + index + "]";
          try {
            const item: unknown = Reflect.get(value, String(index));
            if (typeof item === "string") {
              items.push(item);
            } else {
              wrongType(itemField, "a string");
            }
          } catch {
            unreadable(itemField);
          }
        }
        return items;
      } catch {
        unreadable(field);
        return [];
      }
    },
    object(key) {
      return readContractObject(read(key), fieldPath(key), issues);
    }
  };
}

type DecodedTaskContract = Omit<TaskContractInput, "riskLevel"> & { readonly riskLevel: string };

function decodeTaskContract(raw: unknown): Result<DecodedTaskContract> {
  const issues: ValidationIssue[] = [];
  const contract = readContractObject(raw, "", issues);
  const hypothesis = contract.object("rootCauseHypothesis");
  const budget = contract.object("resourceBudget");
  const policy = contract.object("policyVersion");

  const snapshot: DecodedTaskContract = {
    taskId: contract.string("taskId"),
    projectId: contract.string("projectId"),
    objective: contract.string("objective"),
    baseCommit: contract.string("baseCommit"),
    dependencies: contract.strings("dependencies"),
    allowedFiles: contract.strings("allowedFiles"),
    protectedFiles: contract.strings("protectedFiles"),
    rootCauseHypothesis: {
      mechanism: hypothesis.string("mechanism"),
      observableFailure: hypothesis.string("observableFailure"),
      falsifiableTest: hypothesis.string("falsifiableTest")
    },
    acceptanceCriteria: contract.strings("acceptanceCriteria"),
    requiredTests: contract.strings("requiredTests"),
    requiredArtifacts: contract.strings("requiredArtifacts"),
    riskLevel: contract.string("riskLevel"),
    resourceBudget: {
      cpuCores: budget.number("cpuCores"),
      memoryMb: budget.number("memoryMb"),
      diskMb: budget.number("diskMb"),
      maxProcesses: budget.number("maxProcesses"),
      maxTokens: budget.number("maxTokens"),
      maxCostUsd: budget.number("maxCostUsd"),
      maxWallTimeMs: budget.number("maxWallTimeMs")
    },
    executionTimeoutMs: contract.number("executionTimeoutMs"),
    retryLimit: contract.number("retryLimit"),
    policyVersion: {
      version: policy.string("version"),
      policyDigest: policy.string("policyDigest"),
      constitutionDigest: policy.string("constitutionDigest"),
      statechartDigest: policy.string("statechartDigest"),
      runnerDigest: policy.string("runnerDigest")
    }
  };
  return issues.length ? err(issues) : ok(snapshot);
}



export function lockTaskContract(
  raw: TaskContractInput,
  registry: ProjectRegistry,
  knownTaskIds: ReadonlySet<string> = new Set()
): Result<LockedTaskContract> {
  const decoded = decodeTaskContract(raw);
  if (!decoded.ok) {
    return decoded;
  }
  const input = decoded.value;
  const issues: ValidationIssue[] = [];

  const taskIdCheck = validateTaskId(input.taskId, "taskId");
  if (!taskIdCheck.ok) {
    issues.push(...taskIdCheck.error);
  } else if (knownTaskIds.has(input.taskId)) {
    issues.push({
      code: "DUPLICATE_TASK_ID",
      field: "taskId",
      message: `Task '${input.taskId}' already exists.`
    });
  }

  const projectIdCheck = validateProjectId(input.projectId, "projectId");
  if (!projectIdCheck.ok) {
    issues.push(...projectIdCheck.error);
  }

  const project = registry.get(input.projectId);
  if (project === undefined) {
    issues.push({
      code: "UNRESOLVED_PROJECT",
      field: "projectId",
      message: `Project '${input.projectId}' is not registered in the control plane.`
    });
  }

  if (input.objective.trim().length === 0) {
    issues.push({
      code: "EMPTY_OBJECTIVE",
      field: "objective",
      message: "Objective must be a non-empty human-sourced statement."
    });
  }

  const commitCheck = validateCommitSha(input.baseCommit, "baseCommit");
  if (!commitCheck.ok) {
    issues.push(...commitCheck.error);
  } else if (project !== undefined && input.baseCommit !== project.immutableBaseCommit) {
    issues.push({
      code: "BASE_COMMIT_MISMATCH",
      field: "baseCommit",
      message: "Task baseCommit must match the registered project's immutableBaseCommit."
    });
  }

  const depsCheck = validateNonEmptyStringList(input.dependencies, "dependencies", true);
  if (!depsCheck.ok) {
    issues.push(...depsCheck.error);
  } else {
    for (const depId of depsCheck.value) {
      if (depId === input.taskId) {
        issues.push({
          code: "SELF_DEPENDENCY",
          field: "dependencies",
          message: "Task cannot depend on itself."
        });
      } else if (!knownTaskIds.has(depId)) {
        issues.push({
          code: "UNRESOLVED_TASK_DEPENDENCY",
          field: "dependencies",
          message: `Prerequisite task '${depId}' is unknown.`
        });
      }
    }
  }

  if (input.allowedFiles.length === 0) {
    issues.push({
      code: "EMPTY_ALLOWED_FILES",
      field: "allowedFiles",
      message: "Task contract must declare at least one allowed file."
    });
  }

  const allowedSet = new Set<string>();
  for (let idx = 0; idx < input.allowedFiles.length; idx += 1) {
    const candidate = input.allowedFiles[idx];
    if (candidate === undefined) {
      continue;
    }
    const pathCheck = validateCanonicalRelativePath(candidate, `allowedFiles[${idx}]`);
    if (!pathCheck.ok) {
      issues.push(pathCheck.error);
    } else if (allowedSet.has(pathCheck.value)) {
      issues.push({
        code: "DUPLICATE_ALLOWED_FILE",
        field: `allowedFiles[${idx}]`,
        message: `Duplicate allowed path '${pathCheck.value}'.`
      });
    } else {
      allowedSet.add(pathCheck.value);
    }
  }

  const contractProtectedSet = new Set<string>();
  for (let idx = 0; idx < input.protectedFiles.length; idx += 1) {
    const candidate = input.protectedFiles[idx];
    if (candidate === undefined) {
      continue;
    }
    const pathCheck = validateCanonicalRelativePath(candidate, `protectedFiles[${idx}]`);
    if (!pathCheck.ok) {
      issues.push(pathCheck.error);
    } else {
      contractProtectedSet.add(pathCheck.value);
    }
  }

  const effectiveProtectedSet = new Set<string>([
    ...PLATFORM_PROTECTED_ROOTS,
    ...(project !== undefined ? project.protectedPaths : []),
    ...contractProtectedSet
  ]);

  for (const allowedPath of allowedSet) {
    for (const protectedPath of effectiveProtectedSet) {
      if (pathsOverlap(allowedPath, protectedPath)) {
        issues.push({
          code: "PROTECTED_PATH_CONFLICT",
          field: "allowedFiles",
          message: `Allowed path '${allowedPath}' overlaps protected boundary '${protectedPath}'.`
        });
      }
    }
  }

  if (input.rootCauseHypothesis.mechanism.trim().length === 0) {
    issues.push({
      code: "EMPTY_HYPOTHESIS_MECHANISM",
      field: "rootCauseHypothesis.mechanism",
      message: "Root-cause mechanism must be non-empty."
    });
  }
  if (input.rootCauseHypothesis.observableFailure.trim().length === 0) {
    issues.push({
      code: "EMPTY_HYPOTHESIS_FAILURE",
      field: "rootCauseHypothesis.observableFailure",
      message: "Observable failure or requirement gap must be non-empty."
    });
  }
  if (input.rootCauseHypothesis.falsifiableTest.trim().length === 0) {
    issues.push({
      code: "EMPTY_HYPOTHESIS_TEST",
      field: "rootCauseHypothesis.falsifiableTest",
      message: "Falsifiable test reference must be non-empty."
    });
  }

  const criteriaCheck = validateNonEmptyStringList(
    input.acceptanceCriteria,
    "acceptanceCriteria",
    false
  );
  if (!criteriaCheck.ok) {
    issues.push(...criteriaCheck.error);
  }

  const testsCheck = validateNonEmptyStringList(input.requiredTests, "requiredTests", false);
  if (!testsCheck.ok) {
    issues.push(...testsCheck.error);
  }

  const artifactsCheck = validateNonEmptyStringList(
    input.requiredArtifacts,
    "requiredArtifacts",
    false
  );
  if (!artifactsCheck.ok) {
    issues.push(...artifactsCheck.error);
  }


  const riskLevel = RISK_LEVELS.find(level => level === input.riskLevel);
  if (riskLevel === undefined) {
    issues.push({
      code: "UNKNOWN_RISK_LEVEL",
      field: "riskLevel",
      message: "Risk level must be an approved enum value."
    });
  }

  const budgetChecks = [
    validatePositiveFinite(input.resourceBudget.cpuCores, "resourceBudget.cpuCores"),
    validatePositiveFinite(input.resourceBudget.memoryMb, "resourceBudget.memoryMb"),
    validatePositiveFinite(input.resourceBudget.diskMb, "resourceBudget.diskMb"),
    validatePositiveFinite(input.resourceBudget.maxProcesses, "resourceBudget.maxProcesses"),
    validatePositiveFinite(input.resourceBudget.maxTokens, "resourceBudget.maxTokens"),
    validatePositiveFinite(input.resourceBudget.maxCostUsd, "resourceBudget.maxCostUsd"),
    validatePositiveFinite(input.resourceBudget.maxWallTimeMs, "resourceBudget.maxWallTimeMs")
  ];
  for (const issue of budgetChecks) {
    if (issue !== undefined) {
      issues.push(issue);
    }
  }

  if (
    !Number.isInteger(input.executionTimeoutMs) ||
    input.executionTimeoutMs <= 0 ||
    input.executionTimeoutMs > input.resourceBudget.maxWallTimeMs
  ) {
    issues.push({
      code: "INVALID_EXECUTION_TIMEOUT",
      field: "executionTimeoutMs",
      message: "executionTimeoutMs must be a positive integer within resourceBudget.maxWallTimeMs."
    });
  }

  if (
    !Number.isInteger(input.retryLimit) ||
    input.retryLimit < 0 ||
    input.retryLimit > MAX_BOUNDED_RETRIES
  ) {
    issues.push({
      code: "INVALID_RETRY_LIMIT",
      field: "retryLimit",
      message: `retryLimit must be an integer between 0 and ${MAX_BOUNDED_RETRIES}.`
    });
  }

  if (input.policyVersion.version.trim().length === 0) {
    issues.push({
      code: "EMPTY_POLICY_VERSION",
      field: "policyVersion.version",
      message: "policyVersion.version must be non-empty."
    });
  }

  const policyDigests = [
    validateSha256Digest(input.policyVersion.policyDigest, "policyVersion.policyDigest"),
    validateSha256Digest(
      input.policyVersion.constitutionDigest,
      "policyVersion.constitutionDigest"
    ),
    validateSha256Digest(
      input.policyVersion.statechartDigest,
      "policyVersion.statechartDigest"
    ),
    validateSha256Digest(input.policyVersion.runnerDigest, "policyVersion.runnerDigest")
  ];
  for (const digestResult of policyDigests) {
    if (!digestResult.ok) {
      issues.push(...digestResult.error);
    }
  }

  if (project !== undefined) {
    if (input.policyVersion.policyDigest !== project.policyDigest) {
      issues.push({
        code: "POLICY_DIGEST_MISMATCH",
        field: "policyVersion.policyDigest",
        message: "Task policyDigest must match the registered project's active policyDigest."
      });
    }
    if (input.policyVersion.runnerDigest !== project.trustedRunnerDigest) {
      issues.push({
        code: "RUNNER_DIGEST_MISMATCH",
        field: "policyVersion.runnerDigest",
        message: "Task runnerDigest must match the registered project's trustedRunnerDigest."
      });
    }
  }

  if (issues.length > 0 || riskLevel === undefined || !depsCheck.ok || !criteriaCheck.ok || !testsCheck.ok || !artifactsCheck.ok) {
    return err(issues);
  }

  return ok(
    Object.freeze({
      taskId: input.taskId,
      projectId: input.projectId,
      objective: input.objective.trim(),
      baseCommit: input.baseCommit,
      dependencies: depsCheck.value,
      allowedFiles: Object.freeze(Array.from(allowedSet).sort()),
      protectedFiles: Object.freeze(Array.from(contractProtectedSet).sort()),
      effectiveProtectedFiles: Object.freeze(Array.from(effectiveProtectedSet).sort()),
      rootCauseHypothesis: Object.freeze({
        mechanism: input.rootCauseHypothesis.mechanism.trim(),
        observableFailure: input.rootCauseHypothesis.observableFailure.trim(),
        falsifiableTest: input.rootCauseHypothesis.falsifiableTest.trim()
      }),
      acceptanceCriteria: criteriaCheck.value,
      requiredTests: testsCheck.value,
      requiredArtifacts: artifactsCheck.value,
      riskLevel,
      resourceBudget: Object.freeze({ ...input.resourceBudget }),
      executionTimeoutMs: input.executionTimeoutMs,
      retryLimit: input.retryLimit,
      policyVersion: Object.freeze({
        version: input.policyVersion.version.trim(),
        policyDigest: input.policyVersion.policyDigest,
        constitutionDigest: input.policyVersion.constitutionDigest,
        statechartDigest: input.policyVersion.statechartDigest,
        runnerDigest: input.policyVersion.runnerDigest
      }),
      revision: 1
    })
  );
}
