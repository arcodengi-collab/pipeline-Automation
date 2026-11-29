import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createRegisterProjectCommand } from "@pipeline-ar/client";
import { parseRegisterProjectCommand } from "@pipeline-ar/contracts";
import {
  CONTROL_CENTER_SURFACES,
  deriveOverviewViewModel
} from "@pipeline-ar/control-center";
import {
  MANDATORY_PIPELINE_STAGES,
  ProjectRegistry,
  lockTaskContract,
  validateLifecycleTransition,
  type ProjectRegistrationInput,
  type TaskContractInput
} from "@pipeline-ar/domain";
import {
  PLATFORM_MIGRATIONS,
  SqliteControlPlaneStore,
  type MigrationDefinition
} from "@pipeline-ar/server";

const SAMPLE_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SAMPLE_RUNNER_DIGEST =
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SAMPLE_POLICY_DIGEST =
  "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SAMPLE_CONSTITUTION_DIGEST =
  "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const SAMPLE_CHART_DIGEST =
  "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
const SAMPLE_D05_DIGEST =
  "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

function makeSyntheticProject(
  overrides: Partial<ProjectRegistrationInput> = {}
): ProjectRegistrationInput {
  return {
    projectId: "SYNTH_ALPHA",
    kind: "synthetic",
    repositoryUrl: "https://example.invalid/org/synth-alpha.git",
    immutableBaseCommit: SAMPLE_COMMIT,
    languageProfile: "typescript-node",
    protectedPaths: ["tests/oracle", "tsconfig.json"],
    trustedRunnerDigest: SAMPLE_RUNNER_DIGEST,
    policyDigest: SAMPLE_POLICY_DIGEST,
    registeredByOwner: "arcodengi-collab",
    registeredAtIso: "2026-11-28T04:00:00Z",
    ...overrides
  };
}

function makeTaskContractInput(
  overrides: Partial<TaskContractInput> = {}
): TaskContractInput {
  return {
    taskId: "task-synth-001",
    projectId: "SYNTH_ALPHA",
    objective: "Correct state machine boundary guard in synthetic module",
    baseCommit: SAMPLE_COMMIT,
    dependencies: [],
    allowedFiles: ["src/feature/guard.ts"],
    protectedFiles: ["src/feature/protected-spec.ts"],
    rootCauseHypothesis: {
      mechanism: "Missing state guard permits duplicate transition",
      observableFailure: "tests/oracle/guard.test.ts fails on duplicate event",
      falsifiableTest: "tests/oracle/guard.test.ts::rejects_duplicate_event"
    },
    acceptanceCriteria: ["AC-SYNTH-01"],
    requiredTests: ["tests/oracle/guard.test.ts::rejects_duplicate_event"],
    requiredArtifacts: ["diff", "lint-report", "test-report"],
    riskLevel: "medium",
    resourceBudget: {
      cpuCores: 2,
      memoryMb: 2048,
      diskMb: 1024,
      maxProcesses: 16,
      maxTokens: 50000,
      maxCostUsd: 2.5,
      maxWallTimeMs: 300000
    },
    executionTimeoutMs: 120000,
    retryLimit: 1,
    policyVersion: {
      version: "v3.0.0-phase01",
      policyDigest: SAMPLE_POLICY_DIGEST,
      constitutionDigest: SAMPLE_CONSTITUTION_DIGEST,
      statechartDigest: SAMPLE_CHART_DIGEST,
      runnerDigest: SAMPLE_RUNNER_DIGEST
    },
    ...overrides
  };
}

describe("Phase 01.3 Domain Contracts, Boundaries, and Project Registry", () => {
  it("round-trips a valid synthetic project across client, contracts, server, and control-center", () => {
    const cmdResult = createRegisterProjectCommand(
      "idem-proj-001",
      makeSyntheticProject()
    );
    assert.equal(cmdResult.ok, true);

    const parsed = parseRegisterProjectCommand(cmdResult.value);
    assert.equal(parsed.ok, true);

    const opened = SqliteControlPlaneStore.open(":memory:");
    assert.equal(opened.ok, true);
    const { store } = opened.value;

    const saved = store.registerProject(
      parsed.value.payload,
      parsed.value.idempotencyKey
    );
    assert.equal(saved.ok, true);
    assert.equal(saved.value.projectId, "SYNTH_ALPHA");
    assert.deepEqual(saved.value.protectedPaths, ["tests/oracle", "tsconfig.json"]);

    const snapshot = store.readSnapshot();
    assert.equal(snapshot.ok, true);
    assert.equal(snapshot.value.projects.length, 1);

    const overview = deriveOverviewViewModel(snapshot.value);
    assert.equal(overview.surfaces.length, CONTROL_CENTER_SURFACES.length);
    assert.equal(overview.mandatoryPipelineStages.length, 17);
    assert.equal(overview.gatekeeperChecks.length, 8);
    assert.equal(overview.configuredRoles.length, 5);
    assert.equal(overview.registeredProjects[0]?.projectId, "SYNTH_ALPHA");

    store.close();
  });

  it("rejects invalid identifiers, duplicate registrations, malformed fields, and unratified pilot bindings", () => {
    const emptyRegistry = ProjectRegistry.empty();

    const invalidId = emptyRegistry.register(
      makeSyntheticProject({ projectId: "invalid lowercase id" })
    );
    assert.equal(invalidId.ok, false);
    assert.ok(invalidId.error.some((e) => e.code === "INVALID_PROJECT_ID"));

    const branchInsteadOfSha = emptyRegistry.register(
      makeSyntheticProject({ immutableBaseCommit: "main" })
    );
    assert.equal(branchInsteadOfSha.ok, false);
    assert.ok(branchInsteadOfSha.error.some((e) => e.code === "INVALID_COMMIT_SHA"));

    const traversalPath = emptyRegistry.register(
      makeSyntheticProject({ protectedPaths: ["../outside"] })
    );
    assert.equal(traversalPath.ok, false);
    assert.ok(
      traversalPath.error.some((e) => e.code === "PATH_TRAVERSAL_OR_EMPTY_SEGMENT")
    );

    for (const blockedPilot of ["AR01", "ARCODEGI", "Arcodengi"]) {
      const pilotAsSynthetic = emptyRegistry.register(
        makeSyntheticProject({ projectId: blockedPilot.toUpperCase() })
      );
      assert.equal(pilotAsSynthetic.ok, false);
      assert.ok(
        pilotAsSynthetic.error.some((e) => e.code === "RESERVED_PILOT_ID_BLOCKED")
      );
    }

    const pilotWithoutD05 = emptyRegistry.register(
      makeSyntheticProject({ projectId: "AR01", kind: "pilot" })
    );
    assert.equal(pilotWithoutD05.ok, false);
    assert.ok(
      pilotWithoutD05.error.some((e) => e.code === "PILOT_AUTHORIZATION_REQUIRED")
    );

    const pilotWithD05 = emptyRegistry.register(
      makeSyntheticProject({
        projectId: "AR01",
        kind: "pilot",
        repositoryUrl: "https://example.invalid/org/ar01.git",
        pilotAuthorization: {
          decisionId: "D05",
          ownerIdentity: "arcodengi-collab",
          decisionDigest: SAMPLE_D05_DIGEST,
          ratifiedAtIso: "2026-11-28T05:00:00Z"
        }
      })
    );
    assert.equal(pilotWithD05.ok, true);

    const firstReg = emptyRegistry.register(makeSyntheticProject());
    assert.equal(firstReg.ok, true);

    const duplicateId = firstReg.value.registry.register(
      makeSyntheticProject({
        repositoryUrl: "https://example.invalid/org/another.git"
      })
    );
    assert.equal(duplicateId.ok, false);
    assert.ok(duplicateId.error.some((e) => e.code === "DUPLICATE_PROJECT_ID"));

    const duplicateRepo = firstReg.value.registry.register(
      makeSyntheticProject({ projectId: "SYNTH_BETA" })
    );
    assert.equal(duplicateRepo.ok, false);
    assert.ok(duplicateRepo.error.some((e) => e.code === "DUPLICATE_REPOSITORY_URL"));
  });

  it("rejects unresolved contracts, protected-path overlaps, and invalid budgets while locking valid contracts", () => {
    const emptyRegistry = ProjectRegistry.empty();
    const unresolved = lockTaskContract(makeTaskContractInput(), emptyRegistry);
    assert.equal(unresolved.ok, false);
    assert.ok(unresolved.error.some((e) => e.code === "UNRESOLVED_PROJECT"));

    const regResult = emptyRegistry.register(makeSyntheticProject());
    assert.equal(regResult.ok, true);
    const { registry } = regResult.value;

    const platformOverlap = lockTaskContract(
      makeTaskContractInput({ allowedFiles: ["rules/CUSTOM_LINT.md"] }),
      registry
    );
    assert.equal(platformOverlap.ok, false);
    assert.ok(platformOverlap.error.some((e) => e.code === "PROTECTED_PATH_CONFLICT"));

    const projectOverlap = lockTaskContract(
      makeTaskContractInput({ allowedFiles: ["tests/oracle/case1.ts"] }),
      registry
    );
    assert.equal(projectOverlap.ok, false);
    assert.ok(projectOverlap.error.some((e) => e.code === "PROTECTED_PATH_CONFLICT"));

    const missingDep = lockTaskContract(
      makeTaskContractInput({ dependencies: ["task-missing-999"] }),
      registry
    );
    assert.equal(missingDep.ok, false);
    assert.ok(missingDep.error.some((e) => e.code === "UNRESOLVED_TASK_DEPENDENCY"));

    const timeoutExceedsWall = lockTaskContract(
      makeTaskContractInput({ executionTimeoutMs: 999999 }),
      registry
    );
    assert.equal(timeoutExceedsWall.ok, false);
    assert.ok(timeoutExceedsWall.error.some((e) => e.code === "INVALID_EXECUTION_TIMEOUT"));

    const validLocked = lockTaskContract(makeTaskContractInput(), registry);
    assert.equal(validLocked.ok, true);
    assert.equal(validLocked.value.revision, 1);
    assert.ok(validLocked.value.effectiveProtectedFiles.includes("SYSTEM_CONSTITUTION.md"));
    assert.ok(validLocked.value.effectiveProtectedFiles.includes("tests/oracle"));
  });

  it("rejects every missing required task field before persistence and accepts a valid contract", () => {
    const opened = SqliteControlPlaneStore.open(":memory:");
    assert.equal(opened.ok, true);
    const { store } = opened.value;

    try {
      assert.equal(store.registerProject(makeSyntheticProject(), "idem-missing-fields-project").ok, true);

      const valid = makeTaskContractInput();
      const fields = Object.keys(valid);
      assert.equal(fields.length, 16);
      for (const field of fields) {
        const incomplete = makeTaskContractInput();
        Reflect.deleteProperty(incomplete, field);

        const result = store.lockAndPersistTaskContract(
          incomplete, "idem-missing-" + field, "2026-11-28T04:10:00Z"
        );
        assert.equal(result.ok, false, field);
        assert.ok(result.error.some((issue) => issue.field === field), field);
      }

      const missingNested = makeTaskContractInput();
      Reflect.deleteProperty(missingNested.rootCauseHypothesis, "mechanism");
      const nested = store.lockAndPersistTaskContract(
        missingNested, "idem-missing-nested", "2026-11-28T04:10:00Z"
      );
      assert.equal(nested.ok, false);
      assert.ok(nested.error.some((issue) => issue.field === "rootCauseHypothesis.mechanism"));

      const malformed = makeTaskContractInput();
      Reflect.set(malformed, "requiredTests", [42]);
      const wrongType = store.lockAndPersistTaskContract(
        malformed, "idem-malformed-list", "2026-11-28T04:10:00Z"
      );
      assert.equal(wrongType.ok, false);
      assert.ok(wrongType.error.some((issue) => issue.field === "requiredTests[0]"));

      const falseIterator = makeTaskContractInput();
      Reflect.set(falseIterator, "requiredTests", Object.assign([42], {
        entries: () => [[0, "fake test"]][Symbol.iterator]()
      }));
      const iteratorResult = store.lockAndPersistTaskContract(
        falseIterator, "idem-fake-iterator", "2026-11-28T04:10:00Z"
      );
      assert.equal(iteratorResult.ok, false);
      assert.ok(iteratorResult.error.some((issue) => issue.field === "requiredTests[0]"));

      const invalidRisk = makeTaskContractInput({ objective: "" });
      Reflect.set(invalidRisk, "riskLevel", "unknown");
      const riskResult = store.lockAndPersistTaskContract(
        invalidRisk, "idem-invalid-risk", "2026-11-28T04:10:00Z"
      );
      assert.equal(riskResult.ok, false);
      assert.ok(riskResult.error.some((issue) => issue.code === "UNKNOWN_RISK_LEVEL"));
      assert.ok(riskResult.error.some((issue) => issue.code === "EMPTY_OBJECTIVE"));

      const unreadable = makeTaskContractInput();
      Object.defineProperty(unreadable, "objective", {
        get() { throw new Error("unreadable objective"); }
      });
      const unreadableResult = store.lockAndPersistTaskContract(
        unreadable, "idem-unreadable-objective", "2026-11-28T04:10:00Z"
      );
      assert.equal(unreadableResult.ok, false);
      assert.ok(unreadableResult.error.some((issue) =>
        issue.field === "objective" && issue.code === "UNREADABLE_CONTRACT_FIELD"
      ));

      const compatible = makeTaskContractInput();
      Reflect.deleteProperty(compatible, "objective");
      let objectiveReads = 0;
      Object.setPrototypeOf(compatible, {
        get objective() {
          objectiveReads += 1;
          assert.equal(objectiveReads, 1);
          return "Inherited objective";
        }
      });
      let testListReads = 0;
      const specialList = Object.assign([...valid.requiredTests], { entries: null });
      Object.defineProperty(compatible, "requiredTests", {
        get() {
          testListReads += 1;
          assert.equal(testListReads, 1);
          return specialList;
        }
      });
      const admitted = store.lockAndPersistTaskContract(
        compatible, "idem-compatible-shape", "2026-11-28T04:10:00Z"
      );
      assert.equal(admitted.ok, true);
      assert.equal(objectiveReads, 1);
      assert.equal(testListReads, 1);
      assert.equal(admitted.value.contract.objective, "Inherited objective");
      assert.deepEqual(admitted.value.contract.requiredTests, valid.requiredTests);

      const nullPrototype = makeTaskContractInput({ taskId: "task-synth-002" });
      const plainValues = [...valid.requiredTests];
      Object.setPrototypeOf(plainValues, null);
      Reflect.set(nullPrototype, "requiredTests", plainValues);
      const admittedNullPrototype = store.lockAndPersistTaskContract(
        nullPrototype, "idem-null-prototype-list", "2026-11-28T04:10:00Z"
      );
      assert.equal(admittedNullPrototype.ok, true);
      assert.deepEqual(admittedNullPrototype.value.contract.requiredTests, valid.requiredTests);


      const before = store.verifyIntegrity();
      assert.equal(before.ok, true);
      assert.equal(before.value.taskCount, 2);
      const result = store.lockAndPersistTaskContract(
        makeTaskContractInput({ taskId: "task-synth-003" }), "idem-valid-task-control", "2026-11-28T04:10:00Z"
      );
      assert.equal(result.ok, true);
      const after = store.verifyIntegrity();
      assert.equal(after.ok, true);
      assert.equal(after.value.taskCount, 3);
    } finally {
      store.close();
    }
  });



  it("enforces deterministic 17-stage sequential transitions and sole orchestrator completion", () => {
    const workerAttempt = validateLifecycleTransition({
      actor: "Worker",
      currentState: "KnowledgeAnalysis",
      targetState: "Completed",
      expectedRevision: 17,
      actualRevision: 17,
      completedStages: MANDATORY_PIPELINE_STAGES,
      hasOpenIncident: false
    });
    assert.equal(workerAttempt.ok, false);
    assert.ok(
      workerAttempt.error.some((e) => e.code === "UNAUTHORIZED_LIFECYCLE_WRITER")
    );

    const shortcutAttempt = validateLifecycleTransition({
      actor: "Orchestrator",
      currentState: "IsolatedWorker",
      targetState: "PullRequest",
      expectedRevision: 7,
      actualRevision: 7,
      completedStages: MANDATORY_PIPELINE_STAGES.slice(0, 7),
      hasOpenIncident: false
    });
    assert.equal(shortcutAttempt.ok, false);
    assert.ok(
      shortcutAttempt.error.some((e) => e.code === "NON_SEQUENTIAL_STAGE_TRANSITION")
    );

    const validCompletion = validateLifecycleTransition({
      actor: "Orchestrator",
      currentState: "KnowledgeAnalysis",
      targetState: "Completed",
      expectedRevision: 17,
      actualRevision: 17,
      completedStages: MANDATORY_PIPELINE_STAGES,
      hasOpenIncident: false
    });
    assert.equal(validCompletion.ok, true);
    assert.equal(validCompletion.value.nextState, "Completed");
    assert.equal(validCompletion.value.nextRevision, 18);
  });
});

describe("Phase 01.4 Storage Migrations, Replay, Tamper Detection, and Fixture Restore", () => {
  it("reports a structured failure when opening a database at a directory path", () => {
    const workDir = mkdtempSync(join(tmpdir(), "pipelinear-open-error-"));
    try {
      const result = SqliteControlPlaneStore.open(workDir);
      assert.equal(result.ok, false);
      assert.equal(result.error[0]?.code, "DATABASE_OPEN_FAILED");
      assert.ok(result.error[0]?.message);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("reports a structured failure when restoring a snapshot to an existing directory", () => {
    const workDir = mkdtempSync(join(tmpdir(), "pipelinear-restore-error-"));
    const opened = SqliteControlPlaneStore.open(":memory:");
    assert.equal(opened.ok, true);
    const { store } = opened.value;
    try {
      const fixture = join(workDir, "fixture.sqlite");
      const backup = store.backupToFixtureFile(fixture);
      assert.equal(backup.ok, true);
      const restore = SqliteControlPlaneStore.restoreFromFixtureFile(
        fixture,
        workDir,
        backup.value.fixtureSha256
      );
      assert.equal(restore.ok, false);
      assert.equal(restore.error[0]?.code, "FIXTURE_RESTORE_FAILED");
      assert.ok(restore.error[0]?.message);
    } finally {
      store.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("reports writer contention without partial writes and succeeds after the lock is released", () => {
    const workDir = mkdtempSync(join(tmpdir(), "pipelinear-writer-lock-"));
    const location = join(workDir, "test.sqlite");
    const opened = SqliteControlPlaneStore.open(location);
    const writer = SqliteControlPlaneStore.open(location);
    assert.equal(opened.ok, true);
    assert.equal(writer.ok, true);
    const { store } = opened.value;
    const lock = writer.value.store;
    try {
      assert.equal(store.registerProject(makeSyntheticProject(), "idem-lock-project").ok, true);
      const second = makeSyntheticProject({
        projectId: "SYNTH_BETA",
        repositoryUrl: "https://example.invalid/org/synth-beta.git"
      });
      assert.equal(lock.executeRawConstraintProbe("BEGIN IMMEDIATE").ok, true);
      try {
        const saved = store.registerProject(second, "idem-lock-beta");
        assert.equal(saved.ok, false);
        assert.equal(saved.error[0]?.code, "STORAGE_TRANSACTION_FAILED");
        assert.ok(saved.error[0]?.message);
        const task = store.lockAndPersistTaskContract(
          makeTaskContractInput(), "idem-lock-task", "2026-11-28T04:10:00Z"
        );
        assert.equal(task.ok, false);
        assert.equal(task.error[0]?.code, "STORAGE_TRANSACTION_FAILED");
        assert.ok(task.error[0]?.message);
      } finally {
        assert.equal(lock.executeRawConstraintProbe("ROLLBACK").ok, true);
      }
      const projectAudit = store.registerProject(second, "idem-lock-project");
      assert.equal(projectAudit.ok, false);
      assert.equal(projectAudit.error[0]?.code, "STORAGE_CONSTRAINT_REJECTED");
      const taskAudit = store.lockAndPersistTaskContract(
        makeTaskContractInput(), "idem-lock-project", "2026-11-28T04:10:00Z"
      );
      assert.equal(taskAudit.ok, false);
      assert.equal(taskAudit.error[0]?.code, "STORAGE_CONSTRAINT_REJECTED");
      const before = store.verifyIntegrity();
      assert.equal(before.ok, true);
      assert.equal(before.value.projectCount, 1);
      assert.equal(before.value.taskCount, 0);
      assert.equal(store.registerProject(second, "idem-lock-beta").ok, true);
      assert.equal(store.lockAndPersistTaskContract(
        makeTaskContractInput(), "idem-lock-task", "2026-11-28T04:10:00Z"
      ).ok, true);
      const after = store.verifyIntegrity();
      assert.equal(after.ok, true);
      assert.equal(after.value.projectCount, 2);
      assert.equal(after.value.taskCount, 1);
    } finally {
      lock.close();
      store.close();
      rmSync(workDir, { recursive: true, force: true });
    }
  });



  it("replays versioned migrations idempotently, detects tampered SQL, and restores database fixtures with active constraints", () => {
    const workDir = mkdtempSync(join(tmpdir(), "pipeline-ar-phase01-"));
    try {
      const sourceDbPath = join(workDir, "source.sqlite");
      const fixturePath = join(workDir, "fixture.sqlite");
      const restoredDbPath = join(workDir, "restored.sqlite");

      const opened = SqliteControlPlaneStore.open(sourceDbPath);
      assert.equal(opened.ok, true);
      const sourceStore = opened.value.store;
      assert.equal(opened.value.appliedMigrations.length, 1);
      assert.equal(sourceStore.getSchemaVersion(), 1);

      const projSaved = sourceStore.registerProject(
        makeSyntheticProject(),
        "idem-reg-alpha"
      );
      assert.equal(projSaved.ok, true);

      const taskSaved = sourceStore.lockAndPersistTaskContract(
        makeTaskContractInput(),
        "idem-task-001",
        "2026-11-28T04:10:00Z"
      );
      assert.equal(taskSaved.ok, true);

      const replayOk = sourceStore.replayMigrations(PLATFORM_MIGRATIONS);
      assert.equal(replayOk.ok, true);
      assert.equal(replayOk.value.length, 1);

      const tamperedMigrations: readonly MigrationDefinition[] = [
        {
          version: 1,
          name: "0001_initial_control_plane_schema",
          sql: "SELECT 1;"
        }
      ];
      const tamperCheck = sourceStore.replayMigrations(tamperedMigrations);
      assert.equal(tamperCheck.ok, false);
      assert.ok(
        tamperCheck.error.some((e) => e.code === "MIGRATION_CHECKSUM_MISMATCH")
      );

      const backupResult = sourceStore.backupToFixtureFile(fixturePath);
      assert.equal(backupResult.ok, true);
      sourceStore.close();

      const badDigestRestore = SqliteControlPlaneStore.restoreFromFixtureFile(
        fixturePath,
        restoredDbPath,
        SAMPLE_D05_DIGEST
      );
      assert.equal(badDigestRestore.ok, false);
      assert.ok(
        badDigestRestore.error.some((e) => e.code === "FIXTURE_DIGEST_MISMATCH")
      );

      const restored = SqliteControlPlaneStore.restoreFromFixtureFile(
        fixturePath,
        restoredDbPath,
        backupResult.value.fixtureSha256
      );
      assert.equal(restored.ok, true);
      assert.equal(restored.value.report.schemaVersion, 1);
      assert.equal(restored.value.report.integrityCheck, "ok");
      assert.equal(restored.value.report.foreignKeyViolations, 0);
      assert.equal(restored.value.report.projectCount, 1);
      assert.equal(restored.value.report.taskCount, 1);

      const restoredStore = restored.value.store;
      const snapshot = restoredStore.readSnapshot();
      assert.equal(snapshot.ok, true);
      assert.equal(snapshot.value.projects[0]?.projectId, "SYNTH_ALPHA");
      assert.equal(snapshot.value.lockedTaskCount, 1);

      const fkProbe = restoredStore.executeRawConstraintProbe(`
        INSERT INTO task_contracts (
          task_id, project_id, revision, lifecycle_state, interruption_state,
          contract_digest, contract_json, locked_at_iso
        ) VALUES (
          'orphan-task', 'MISSING_PROJ', 1, 'TaskQueue', 'Active',
          '${SAMPLE_POLICY_DIGEST}', '{}', '2026-11-28T04:20:00Z'
        );
      `);
      assert.equal(fkProbe.ok, false);
      assert.equal(fkProbe.error[0]?.code, "SQLITE_CONSTRAINT_ENFORCED");

      const pilotCheckProbe = restoredStore.executeRawConstraintProbe(`
        INSERT INTO projects (
          project_id, kind, repository_url, immutable_base_commit, language_profile,
          protected_paths_json, trusted_runner_digest, policy_digest,
          registered_by_owner, registered_at_iso,
          d05_owner_identity, d05_decision_digest, d05_ratified_at_iso
        ) VALUES (
          'AR01', 'pilot', 'https://example.invalid/ar01.git', '${SAMPLE_COMMIT}',
          'typescript-node', '["tests"]', '${SAMPLE_RUNNER_DIGEST}', '${SAMPLE_POLICY_DIGEST}',
          'arcodengi-collab', '2026-11-28T04:20:00Z', NULL, NULL, NULL
        );
      `);
      assert.equal(pilotCheckProbe.ok, false);
      assert.equal(pilotCheckProbe.error[0]?.code, "SQLITE_CONSTRAINT_ENFORCED");

      restoredStore.close();
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
