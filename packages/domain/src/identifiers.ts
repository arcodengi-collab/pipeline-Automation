import { err, ok, type Result, type ValidationIssue } from "./result.js";

const PROJECT_ID_PATTERN = /^[A-Z0-9][A-Z0-9_-]{1,63}$/;
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,95}$/;
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/;
const REPOSITORY_URL_PATTERN = /^(?:https:\/\/|file:\/\/\/)[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+$/;

export const RESERVED_UNRATIFIED_PILOT_IDS: readonly string[] = [
  "AR01",
  "ARCODEGI",
  "ARCODENGI"
];

export function isReservedPilotId(candidate: string): boolean {
  const normalized = candidate.trim().toUpperCase();
  return RESERVED_UNRATIFIED_PILOT_IDS.includes(normalized);
}

export function validateProjectId(value: string, field = "projectId"): Result<string> {
  if (!PROJECT_ID_PATTERN.test(value)) {
    return err([
      {
        code: "INVALID_PROJECT_ID",
        field,
        message: "Project identifier must match ^[A-Z0-9][A-Z0-9_-]{1,63}$."
      }
    ]);
  }
  return ok(value);
}

export function validateTaskId(value: string, field = "taskId"): Result<string> {
  if (!TASK_ID_PATTERN.test(value)) {
    return err([
      {
        code: "INVALID_TASK_ID",
        field,
        message: "Task identifier must match ^[A-Za-z0-9][A-Za-z0-9_-]{2,95}$."
      }
    ]);
  }
  return ok(value);
}

export function validateCommitSha(value: string, field = "baseCommit"): Result<string> {
  if (!COMMIT_SHA_PATTERN.test(value)) {
    return err([
      {
        code: "INVALID_COMMIT_SHA",
        field,
        message: "Commit reference must be an immutable 40-character lowercase hex SHA."
      }
    ]);
  }
  return ok(value);
}

export function validateSha256Digest(value: string, field: string): Result<string> {
  if (!SHA256_HEX_PATTERN.test(value)) {
    return err([
      {
        code: "INVALID_SHA256_DIGEST",
        field,
        message: "Digest must be a 64-character lowercase hexadecimal SHA-256 string."
      }
    ]);
  }
  return ok(value);
}

export function validateIsoTimestamp(value: string, field: string): Result<string> {
  if (!ISO_TIMESTAMP_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
    return err([
      {
        code: "INVALID_ISO_TIMESTAMP",
        field,
        message: "Timestamp must be a valid ISO-8601 date-time with explicit offset."
      }
    ]);
  }
  return ok(value);
}

export function validateRepositoryUrl(value: string, field = "repositoryUrl"): Result<string> {
  if (!REPOSITORY_URL_PATTERN.test(value) || value.includes("..")) {
    return err([
      {
        code: "INVALID_REPOSITORY_URL",
        field,
        message: "Repository URL must be a canonical https:// or file:/// URI without traversal."
      }
    ]);
  }
  return ok(value);
}

export function validateCanonicalRelativePath(
  value: string,
  field: string
): Result<string, ValidationIssue> {
  if (
    value.length === 0 ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.includes("\\") ||
    value.includes("\0") ||
    /^[A-Za-z]:/.test(value)
  ) {
    return err({
      code: "INVALID_RELATIVE_PATH",
      field,
      message: "Path must be project-relative using forward slashes without drive prefixes or trailing slashes."
    });
  }
  const segments = value.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      return err({
        code: "PATH_TRAVERSAL_OR_EMPTY_SEGMENT",
        field,
        message: "Path must not contain empty, dot, or parent-traversal segments."
      });
    }
  }
  return ok(value);
}

export function pathsOverlap(pathA: string, pathB: string): boolean {
  return (
    pathA === pathB ||
    pathA.startsWith(`${pathB}/`) ||
    pathB.startsWith(`${pathA}/`)
  );
}
