import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  CONTRACT_SCHEMA_VERSION,
  type ControlPlaneSnapshotDto,
  type ProjectSummaryDto
} from "@pipeline-ar/contracts";
import {
  ProjectRegistry,
  err,
  lockTaskContract,
  ok,
  validateProjectRegistration,
  type LockedTaskContract,
  type ProjectRegistration,
  type ProjectRegistrationInput,
  type Result,
  type TaskContractInput,
  type ValidationIssue
} from "@pipeline-ar/domain";
import {
  PLATFORM_MIGRATIONS,
  applyMigrations,
  sha256Hex,
  type AppliedMigrationRecord,
  type MigrationDefinition
} from "./migrations.js";

export interface DatabaseIntegrityReport {
  readonly schemaVersion: number;
  readonly integrityCheck: string;
  readonly foreignKeyViolations: number;
  readonly projectCount: number;
  readonly taskCount: number;
  readonly fileSha256?: string;
}

function parseStringArrayJson(raw: string): Result<readonly string[], ValidationIssue> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
      return err({
        code: "CORRUPT_STORED_ARRAY",
        field: "protected_paths_json",
        message: "Stored JSON column is not a string array."
      });
    }
    return ok(parsed);
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : "Invalid JSON";
    return err({
      code: "CORRUPT_STORED_JSON",
      field: "protected_paths_json",
      message: detail
    });
  }
}

function storageIssue(code: string, field: string, failure: unknown): ValidationIssue {
  return { code, field, message: failure instanceof Error ? failure.message : "SQLite or filesystem operation failed." };
}

function closeAfterFailure(db: DatabaseSync | undefined, issues: readonly ValidationIssue[]): Result<never> {
  try {
    db?.close();
  } catch (failure: unknown) {
    return err([...issues, storageIssue("DATABASE_CLOSE_FAILED", "database", failure)]);
  }
  return err(issues);
}

export class SqliteControlPlaneStore {
  private readonly db: DatabaseSync;
  private readonly location: string;

  private constructor(db: DatabaseSync, location: string) {
    this.db = db;
    this.location = location;
  }

  private beginWriteTransaction(field: string): Result<void> {
    try {
      this.db.exec("BEGIN IMMEDIATE TRANSACTION;");
      return ok(undefined);
    } catch (failure: unknown) {
      return err([storageIssue("STORAGE_TRANSACTION_FAILED", field, failure)]);
    }
  }

  private rejectWriteTransaction(field: string, failure: unknown): Result<never> {
    const issue = storageIssue("STORAGE_CONSTRAINT_REJECTED", field, failure);
    try {
      this.db.exec("ROLLBACK;");
    } catch (rollbackFailure: unknown) {
      return err([issue, storageIssue("STORAGE_ROLLBACK_FAILED", field, rollbackFailure)]);
    }
    return err([issue]);
  }

  public static open(
    location = ":memory:",
    migrations: readonly MigrationDefinition[] = PLATFORM_MIGRATIONS,
    nowIso = "2026-11-28T00:00:00Z"
  ): Result<{
    readonly store: SqliteControlPlaneStore;
    readonly appliedMigrations: readonly AppliedMigrationRecord[];
  }> {
    let db: DatabaseSync | undefined;
    try {
      if (location !== ":memory:") {
        mkdirSync(dirname(location), { recursive: true });
      }
      db = new DatabaseSync(location);
      db.exec("PRAGMA foreign_keys = ON;");
      const migrationResult = applyMigrations(db, migrations, nowIso);
      if (!migrationResult.ok) {
        return closeAfterFailure(db, migrationResult.error);
      }
      return ok({
        store: new SqliteControlPlaneStore(db, location),
        appliedMigrations: migrationResult.value
      });
    } catch (failure: unknown) {
      return closeAfterFailure(db, [storageIssue("DATABASE_OPEN_FAILED", "location", failure)]);
    }
  }

  public replayMigrations(
    migrations: readonly MigrationDefinition[] = PLATFORM_MIGRATIONS,
    nowIso = "2026-11-28T00:00:00Z"
  ): Result<readonly AppliedMigrationRecord[]> {
    return applyMigrations(this.db, migrations, nowIso);
  }

  public getSchemaVersion(): number {
    const row = this.db
      .prepare("SELECT COALESCE(MAX(version), 0) AS max_version FROM schema_migrations")
      .get();
    const val = row !== undefined ? row["max_version"] : 0;
    return typeof val === "number" ? val : 0;
  }

  public loadProjectRegistry(): Result<ProjectRegistry> {
    const rows = this.db
      .prepare(
        `SELECT
          project_id, kind, repository_url, immutable_base_commit, language_profile,
          protected_paths_json, trusted_runner_digest, policy_digest,
          registered_by_owner, registered_at_iso,
          d05_owner_identity, d05_decision_digest, d05_ratified_at_iso
        FROM projects
        ORDER BY project_id ASC`
      )
      .all();

    let registry = ProjectRegistry.empty();
    for (const row of rows) {
      const projectId = row["project_id"];
      const kind = row["kind"];
      const repositoryUrl = row["repository_url"];
      const immutableBaseCommit = row["immutable_base_commit"];
      const languageProfile = row["language_profile"];
      const protectedPathsJson = row["protected_paths_json"];
      const trustedRunnerDigest = row["trusted_runner_digest"];
      const policyDigest = row["policy_digest"];
      const registeredByOwner = row["registered_by_owner"];
      const registeredAtIso = row["registered_at_iso"];
      const d05Owner = row["d05_owner_identity"];
      const d05Digest = row["d05_decision_digest"];
      const d05RatifiedAt = row["d05_ratified_at_iso"];

      if (
        typeof projectId !== "string" ||
        (kind !== "synthetic" && kind !== "pilot") ||
        typeof repositoryUrl !== "string" ||
        typeof immutableBaseCommit !== "string" ||
        (languageProfile !== "typescript-node" && languageProfile !== "rust") ||
        typeof protectedPathsJson !== "string" ||
        typeof trustedRunnerDigest !== "string" ||
        typeof policyDigest !== "string" ||
        typeof registeredByOwner !== "string" ||
        typeof registeredAtIso !== "string"
      ) {
        return err([
          {
            code: "CORRUPT_PROJECT_ROW",
            field: "projects",
            message: "Stored project record failed strict column type verification."
          }
        ]);
      }

      const pathsParsed = parseStringArrayJson(protectedPathsJson);
      if (!pathsParsed.ok) {
        return err([pathsParsed.error]);
      }

      const input: ProjectRegistrationInput =
        typeof d05Owner === "string" &&
        typeof d05Digest === "string" &&
        typeof d05RatifiedAt === "string"
          ? {
              projectId,
              kind,
              repositoryUrl,
              immutableBaseCommit,
              languageProfile,
              protectedPaths: pathsParsed.value,
              trustedRunnerDigest,
              policyDigest,
              registeredByOwner,
              registeredAtIso,
              pilotAuthorization: {
                decisionId: "D05",
                ownerIdentity: d05Owner,
                decisionDigest: d05Digest,
                ratifiedAtIso: d05RatifiedAt
              }
            }
          : {
              projectId,
              kind,
              repositoryUrl,
              immutableBaseCommit,
              languageProfile,
              protectedPaths: pathsParsed.value,
              trustedRunnerDigest,
              policyDigest,
              registeredByOwner,
              registeredAtIso
            };

      const added = registry.register(input);
      if (!added.ok) {
        return added;
      }
      registry = added.value.registry;
    }

    return ok(registry);
  }

  public registerProject(
    input: ProjectRegistrationInput,
    idempotencyKey: string
  ): Result<ProjectRegistration> {
    if (idempotencyKey.trim().length === 0) {
      return err([
        {
          code: "EMPTY_IDEMPOTENCY_KEY",
          field: "idempotencyKey",
          message: "idempotencyKey must be non-empty."
        }
      ]);
    }

    const validated = validateProjectRegistration(input);
    if (!validated.ok) {
      return validated;
    }

    const currentRegistryResult = this.loadProjectRegistry();
    if (!currentRegistryResult.ok) {
      return currentRegistryResult;
    }

    const registrationAttempt = currentRegistryResult.value.register(validated.value);
    if (!registrationAttempt.ok) {
      return registrationAttempt;
    }

    const reg = registrationAttempt.value.registration;
    const payloadDigest = sha256Hex(JSON.stringify(reg));

    const transaction = this.beginWriteTransaction("projects");
    if (!transaction.ok) {
      return transaction;
    }
    try {
      const insertProject = this.db.prepare(`
        INSERT INTO projects (
          project_id, kind, repository_url, immutable_base_commit, language_profile,
          protected_paths_json, trusted_runner_digest, policy_digest,
          registered_by_owner, registered_at_iso,
          d05_owner_identity, d05_decision_digest, d05_ratified_at_iso
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertProject.run(
        reg.projectId,
        reg.kind,
        reg.repositoryUrl,
        reg.immutableBaseCommit,
        reg.languageProfile,
        JSON.stringify(reg.protectedPaths),
        reg.trustedRunnerDigest,
        reg.policyDigest,
        reg.registeredByOwner,
        reg.registeredAtIso,
        reg.pilotAuthorization !== undefined ? reg.pilotAuthorization.ownerIdentity : null,
        reg.pilotAuthorization !== undefined ? reg.pilotAuthorization.decisionDigest : null,
        reg.pilotAuthorization !== undefined ? reg.pilotAuthorization.ratifiedAtIso : null
      );

      const insertAudit = this.db.prepare(`
        INSERT INTO audit_outbox (
          idempotency_key, actor, project_id, task_id, action_type, payload_digest, recorded_at_iso
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      insertAudit.run(
        idempotencyKey,
        reg.registeredByOwner,
        reg.projectId,
        null,
        "PROJECT_REGISTERED",
        payloadDigest,
        reg.registeredAtIso
      );

      this.db.exec("COMMIT;");
      return ok(reg);
    } catch (caught: unknown) {
      return this.rejectWriteTransaction("projects", caught);
    }
  }

  public lockAndPersistTaskContract(
    input: TaskContractInput,
    idempotencyKey: string,
    lockedAtIso: string
  ): Result<{ readonly contract: LockedTaskContract; readonly contractDigest: string }> {
    const registryResult = this.loadProjectRegistry();
    if (!registryResult.ok) {
      return registryResult;
    }

    const existingRows = this.db.prepare("SELECT task_id FROM task_contracts").all();
    const knownIds = new Set<string>();
    for (const row of existingRows) {
      const id = row["task_id"];
      if (typeof id === "string") {
        knownIds.add(id);
      }
    }

    const lockedResult = lockTaskContract(input, registryResult.value, knownIds);
    if (!lockedResult.ok) {
      return lockedResult;
    }

    const contract = lockedResult.value;
    const serialized = JSON.stringify(contract);
    const contractDigest = sha256Hex(serialized);

    const transaction = this.beginWriteTransaction("task_contracts");
    if (!transaction.ok) {
      return transaction;
    }
    try {
      this.db
        .prepare(
          `INSERT INTO task_contracts (
            task_id, project_id, revision, lifecycle_state, interruption_state,
            contract_digest, contract_json, locked_at_iso
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          contract.taskId,
          contract.projectId,
          contract.revision,
          "TaskQueue",
          "Active",
          contractDigest,
          serialized,
          lockedAtIso
        );

      this.db
        .prepare(
          `INSERT INTO audit_outbox (
            idempotency_key, actor, project_id, task_id, action_type, payload_digest, recorded_at_iso
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          idempotencyKey,
          "Orchestrator",
          contract.projectId,
          contract.taskId,
          "TASK_CONTRACT_LOCKED",
          contractDigest,
          lockedAtIso
        );

      this.db.exec("COMMIT;");
      return ok({ contract, contractDigest });
    } catch (caught: unknown) {
      return this.rejectWriteTransaction("task_contracts", caught);
    }
  }

  public readSnapshot(): Result<ControlPlaneSnapshotDto> {
    const registryResult = this.loadProjectRegistry();
    if (!registryResult.ok) {
      return registryResult;
    }

    const summaries: ProjectSummaryDto[] = registryResult.value.list().map((proj) => ({
      projectId: proj.projectId,
      kind: proj.kind,
      languageProfile: proj.languageProfile,
      immutableBaseCommit: proj.immutableBaseCommit,
      policyDigest: proj.policyDigest,
      trustedRunnerDigest: proj.trustedRunnerDigest
    }));

    const taskCountRow = this.db
      .prepare("SELECT COUNT(*) AS total FROM task_contracts")
      .get();
    const lockedTaskCount =
      taskCountRow !== undefined && typeof taskCountRow["total"] === "number"
        ? taskCountRow["total"]
        : 0;

    const stopRow = this.db
      .prepare("SELECT flag_value FROM runtime_flags WHERE flag_key = 'emergency_stop'")
      .get();
    const emergencyStopActive =
      stopRow !== undefined && stopRow["flag_value"] === "true";

    return ok({
      schemaVersion: CONTRACT_SCHEMA_VERSION,
      schemaMigrationVersion: this.getSchemaVersion(),
      emergencyStopActive,
      projects: summaries,
      lockedTaskCount
    });
  }

  public executeRawConstraintProbe(sql: string): Result<void> {
    try {
      this.db.exec(sql);
      return ok(undefined);
    } catch (caught: unknown) {
      const detail = caught instanceof Error ? caught.message : "Constraint violation";
      return err([
        {
          code: "SQLITE_CONSTRAINT_ENFORCED",
          field: "sqlite",
          message: detail
        }
      ]);
    }
  }

  public backupToFixtureFile(fixturePath: string): Result<{ readonly fixtureSha256: string }> {
    try {
      mkdirSync(dirname(fixturePath), { recursive: true });
      const normalized = fixturePath.replace(/\\/g, "/").replace(/'/g, "''");
      this.db.exec(`VACUUM INTO '${normalized}';`);
      const bytes = readFileSync(fixturePath);
      return ok({ fixtureSha256: sha256Hex(bytes) });
    } catch (caught: unknown) {
      const detail = caught instanceof Error ? caught.message : "Backup failed";
      return err([
        {
          code: "BACKUP_FAILED",
          field: "fixturePath",
          message: detail
        }
      ]);
    }
  }

  public static restoreFromFixtureFile(
    fixturePath: string,
    restoredDbPath: string,
    expectedFixtureSha256?: string
  ): Result<{
    readonly store: SqliteControlPlaneStore;
    readonly report: DatabaseIntegrityReport;
  }> {
    let openedStore: SqliteControlPlaneStore | undefined;
    let failureField = "fixturePath";
    try {
      if (!existsSync(fixturePath)) {
        return err([{
          code: "MISSING_FIXTURE_FILE",
          field: "fixturePath",
          message: "Fixture file is missing: " + fixturePath
        }]);
      }

      const actualSha256 = sha256Hex(readFileSync(fixturePath));
      if (expectedFixtureSha256 !== undefined && actualSha256 !== expectedFixtureSha256) {
        return err([{
          code: "FIXTURE_DIGEST_MISMATCH",
          field: "expectedFixtureSha256",
          message: "Fixture SHA-256 digest did not match expected digest before restore."
        }]);
      }

      failureField = "restoredDbPath";
      mkdirSync(dirname(restoredDbPath), { recursive: true });
      copyFileSync(fixturePath, restoredDbPath);
      const opened = SqliteControlPlaneStore.open(restoredDbPath);
      if (!opened.ok) {
        return opened;
      }
      openedStore = opened.value.store;
      const report = openedStore.verifyIntegrity();
      if (!report.ok) {
        return closeAfterFailure(openedStore.db, report.error);
      }

      return ok({ store: openedStore, report: { ...report.value, fileSha256: actualSha256 } });
    } catch (failure: unknown) {
      return closeAfterFailure(openedStore?.db, [storageIssue("FIXTURE_RESTORE_FAILED", failureField, failure)]);
    }
  }

  public verifyIntegrity(): Result<DatabaseIntegrityReport> {
    const integrityRow = this.db.prepare("PRAGMA integrity_check;").get();
    const integrityText =
      integrityRow !== undefined && typeof integrityRow["integrity_check"] === "string"
        ? integrityRow["integrity_check"]
        : "unknown";

    const fkRows = this.db.prepare("PRAGMA foreign_key_check;").all();
    if (integrityText !== "ok" || fkRows.length > 0) {
      return err([
        {
          code: "DATABASE_INTEGRITY_FAILURE",
          field: "database",
          message: `Integrity=${integrityText}, foreignKeyViolations=${fkRows.length}`
        }
      ]);
    }

    const projectRow = this.db.prepare("SELECT COUNT(*) AS count FROM projects").get();
    const taskRow = this.db.prepare("SELECT COUNT(*) AS count FROM task_contracts").get();

    const baseReport: DatabaseIntegrityReport = {
      schemaVersion: this.getSchemaVersion(),
      integrityCheck: integrityText,
      foreignKeyViolations: fkRows.length,
      projectCount:
        projectRow !== undefined && typeof projectRow["count"] === "number"
          ? projectRow["count"]
          : 0,
      taskCount:
        taskRow !== undefined && typeof taskRow["count"] === "number"
          ? taskRow["count"]
          : 0
    };

    if (this.location !== ":memory:" && existsSync(this.location)) {
      return ok({
        ...baseReport,
        fileSha256: sha256Hex(readFileSync(this.location))
      });
    }

    return ok(baseReport);
  }

  public close(): void {
    this.db.close();
  }
}
