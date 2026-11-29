import { createHash } from "node:crypto";
import { err, ok, type Result, type ValidationIssue } from "@pipeline-ar/domain";

export type SqlPrimitive = string | number | bigint | null | Uint8Array;

export interface SqlStatementPort {
  run(...params: SqlPrimitive[]): unknown;
  all(...params: SqlPrimitive[]): Array<Record<string, unknown>>;
}

export interface SqlDatabasePort {
  exec(sql: string): void;
  prepare(sql: string): SqlStatementPort;
}

export interface MigrationDefinition {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export interface AppliedMigrationRecord {
  readonly version: number;
  readonly name: string;
  readonly checksumSha256: string;
  readonly appliedAtIso: string;
}

export function sha256Hex(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export const PLATFORM_MIGRATIONS: readonly MigrationDefinition[] = Object.freeze([
  {
    version: 1,
    name: "0001_initial_control_plane_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS projects (
        project_id TEXT PRIMARY KEY CHECK (length(project_id) BETWEEN 2 AND 64),
        kind TEXT NOT NULL CHECK (kind IN ('synthetic', 'pilot')),
        repository_url TEXT NOT NULL UNIQUE CHECK (length(repository_url) > 0),
        immutable_base_commit TEXT NOT NULL CHECK (length(immutable_base_commit) = 40),
        language_profile TEXT NOT NULL CHECK (language_profile IN ('typescript-node', 'rust')),
        protected_paths_json TEXT NOT NULL CHECK (length(protected_paths_json) >= 2),
        trusted_runner_digest TEXT NOT NULL CHECK (length(trusted_runner_digest) = 64),
        policy_digest TEXT NOT NULL CHECK (length(policy_digest) = 64),
        registered_by_owner TEXT NOT NULL CHECK (length(registered_by_owner) > 0),
        registered_at_iso TEXT NOT NULL CHECK (length(registered_at_iso) >= 20),
        d05_owner_identity TEXT,
        d05_decision_digest TEXT,
        d05_ratified_at_iso TEXT,
        CHECK (
          (kind = 'synthetic' AND d05_decision_digest IS NULL) OR
          (kind = 'pilot' AND d05_owner_identity IS NOT NULL AND length(d05_decision_digest) = 64 AND d05_ratified_at_iso IS NOT NULL)
        )
      ) STRICT;

      CREATE TABLE IF NOT EXISTS task_contracts (
        task_id TEXT PRIMARY KEY CHECK (length(task_id) BETWEEN 3 AND 96),
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        lifecycle_state TEXT NOT NULL,
        interruption_state TEXT NOT NULL CHECK (interruption_state IN ('Active', 'Checkpointed', 'Halted', 'Stopped', 'Revalidation')),
        contract_digest TEXT NOT NULL CHECK (length(contract_digest) = 64),
        contract_json TEXT NOT NULL,
        locked_at_iso TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS task_leases (
        lease_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL UNIQUE REFERENCES task_contracts(task_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
        principal_id TEXT NOT NULL,
        fenced_epoch INTEGER NOT NULL CHECK (fenced_epoch >= 1),
        bound_revision INTEGER NOT NULL CHECK (bound_revision >= 1),
        expires_at_iso TEXT NOT NULL,
        revoked INTEGER NOT NULL CHECK (revoked IN (0, 1))
      ) STRICT;

      CREATE TABLE IF NOT EXISTS audit_outbox (
        sequence_id INTEGER PRIMARY KEY AUTOINCREMENT,
        idempotency_key TEXT NOT NULL UNIQUE,
        actor TEXT NOT NULL,
        project_id TEXT,
        task_id TEXT,
        action_type TEXT NOT NULL,
        payload_digest TEXT NOT NULL CHECK (length(payload_digest) = 64),
        recorded_at_iso TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS runtime_flags (
        flag_key TEXT PRIMARY KEY,
        flag_value TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      ) STRICT;

      INSERT OR IGNORE INTO runtime_flags (flag_key, flag_value, updated_at_iso)
      VALUES ('emergency_stop', 'false', '2026-11-28T00:00:00Z');
    `
  }
]);

export function applyMigrations(
  db: SqlDatabasePort,
  migrations: readonly MigrationDefinition[] = PLATFORM_MIGRATIONS,
  nowIso = "2026-11-28T00:00:00Z"
): Result<readonly AppliedMigrationRecord[]> {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY CHECK (version >= 1),
      name TEXT NOT NULL UNIQUE,
      checksum_sha256 TEXT NOT NULL CHECK (length(checksum_sha256) = 64),
      applied_at_iso TEXT NOT NULL
    ) STRICT;
  `);

  const selectExisting = db.prepare(
    "SELECT version, name, checksum_sha256, applied_at_iso FROM schema_migrations ORDER BY version ASC"
  );
  const existingRows = selectExisting.all();
  const existingByVersion = new Map<number, AppliedMigrationRecord>();

  for (const row of existingRows) {
    const version = row["version"];
    const name = row["name"];
    const checksum = row["checksum_sha256"];
    const appliedAt = row["applied_at_iso"];
    if (
      typeof version === "number" &&
      typeof name === "string" &&
      typeof checksum === "string" &&
      typeof appliedAt === "string"
    ) {
      existingByVersion.set(version, {
        version,
        name,
        checksumSha256: checksum,
        appliedAtIso: appliedAt
      });
    }
  }

  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  for (let idx = 0; idx < ordered.length; idx += 1) {
    const migration = ordered[idx];
    if (migration === undefined) {
      continue;
    }
    if (migration.version !== idx + 1) {
      return err([
        {
          code: "NON_CONTIGUOUS_MIGRATION_VERSION",
          field: "migrations",
          message: `Expected migration version ${idx + 1}, got ${migration.version}.`
        }
      ]);
    }

    const expectedChecksum = sha256Hex(`${migration.version}:${migration.name}:${migration.sql}`);
    const alreadyApplied = existingByVersion.get(migration.version);
    if (alreadyApplied !== undefined) {
      if (
        alreadyApplied.name !== migration.name ||
        alreadyApplied.checksumSha256 !== expectedChecksum
      ) {
        const issue: ValidationIssue = {
          code: "MIGRATION_CHECKSUM_MISMATCH",
          field: `migration[${migration.version}]`,
          message: `Applied migration v${migration.version} does not match expected immutable checksum.`
        };
        return err([issue]);
      }
      continue;
    }

    db.exec("BEGIN IMMEDIATE TRANSACTION;");
    try {
      db.exec(migration.sql);
      const insertStmt = db.prepare(
        "INSERT INTO schema_migrations (version, name, checksum_sha256, applied_at_iso) VALUES (?, ?, ?, ?)"
      );
      insertStmt.run(migration.version, migration.name, expectedChecksum, nowIso);
      db.exec("COMMIT;");
      existingByVersion.set(migration.version, {
        version: migration.version,
        name: migration.name,
        checksumSha256: expectedChecksum,
        appliedAtIso: nowIso
      });
    } catch (caught: unknown) {
      db.exec("ROLLBACK;");
      const detail = caught instanceof Error ? caught.message : "Unknown SQLite migration error";
      return err([
        {
          code: "MIGRATION_EXECUTION_FAILED",
          field: `migration[${migration.version}]`,
          message: detail
        }
      ]);
    }
  }

  return ok(
    Array.from(existingByVersion.values()).sort((a, b) => a.version - b.version)
  );
}
