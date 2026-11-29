import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync
} from "node:fs";
import { join, relative, resolve } from "node:path";

const WORKSPACE_ROOT = resolve(import.meta.dirname, "..");
const TMP_BASE = join(WORKSPACE_ROOT, ".tmp");
const TSC_ENTRYPOINT = join(WORKSPACE_ROOT, "node_modules", "typescript", "bin", "tsc");

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function collectFilesRecursive(dirPath, baseDir = dirPath) {
  if (!existsSync(dirPath)) {
    return [];
  }
  const entries = readdirSync(dirPath).sort();
  const collected = [];
  for (const entry of entries) {
    const full = join(dirPath, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collected.push(...collectFilesRecursive(full, baseDir));
    } else if (st.isFile()) {
      collected.push(relative(baseDir, full).replace(/\\/g, "/"));
    }
  }
  return collected.sort();
}

const COPY_ROOT_ENTRIES = [
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  "tsconfig.base.json",
  "tsconfig.json",
  "packages",
  "apps",
  "tests"
];

const TOPOLOGICAL_PACKAGES = [
  { name: "@pipeline-ar/domain", relDir: "packages/domain", publishInternal: true },
  { name: "@pipeline-ar/contracts", relDir: "packages/contracts", publishInternal: true },
  { name: "@pipeline-ar/client", relDir: "packages/client", publishInternal: true },
  { name: "@pipeline-ar/control-center", relDir: "apps/control-center", publishInternal: true },
  { name: "@pipeline-ar/server", relDir: "apps/server", publishInternal: true },
  { name: "@pipeline-ar/tests", relDir: "tests", publishInternal: false }
];

const OUTPUT_DIRS = TOPOLOGICAL_PACKAGES.map((p) => `${p.relDir}/dist`);

function stageCleanSourceTree(destDir) {
  for (const item of COPY_ROOT_ENTRIES) {
    const src = join(WORKSPACE_ROOT, item);
    if (!existsSync(src)) {
      continue;
    }
    cpSync(src, join(destDir, item), {
      recursive: true,
      filter: (candidate) => {
        const normalized = candidate.replace(/\\/g, "/");
        return (
          !normalized.includes("/node_modules") &&
          !normalized.includes("/dist") &&
          !normalized.endsWith(".tsbuildinfo")
        );
      }
    });
  }
}

function hashOutputs(targetRoot) {
  const manifest = [];
  for (const relDir of OUTPUT_DIRS) {
    const absDir = join(targetRoot, relDir);
    const files = collectFilesRecursive(absDir);
    for (const f of files) {
      const relFromRoot = `${relDir}/${f}`;
      manifest.push({
        path: relFromRoot,
        sha256: sha256File(join(absDir, f))
      });
    }
  }
  const combinedDigest = createHash("sha256")
    .update(manifest.map((m) => `${m.path}:${m.sha256}`).join("\n"))
    .digest("hex");
  return { combinedDigest, files: manifest };
}

function buildIsolatedTree(checkoutDir) {
  for (const pkg of TOPOLOGICAL_PACKAGES) {
    execFileSync(
      process.execPath,
      [TSC_ENTRYPOINT, "-p", `${pkg.relDir}/tsconfig.json`],
      { cwd: checkoutDir, stdio: "pipe" }
    );
    if (pkg.publishInternal) {
      const targetPkgDir = join(checkoutDir, "node_modules", ...pkg.name.split("/"));
      mkdirSync(targetPkgDir, { recursive: true });
      cpSync(
        join(checkoutDir, pkg.relDir, "package.json"),
        join(targetPkgDir, "package.json")
      );
      cpSync(
        join(checkoutDir, pkg.relDir, "dist"),
        join(targetPkgDir, "dist"),
        { recursive: true }
      );
    }
  }

  execFileSync(
    process.execPath,
    ["--test", "tests/dist/phase01.test.js"],
    { cwd: checkoutDir, stdio: "pipe" }
  );

  return hashOutputs(checkoutDir);
}

mkdirSync(TMP_BASE, { recursive: true });
const scratch = mkdtempSync(join(TMP_BASE, "repro-build-"));
try {
  const checkoutA = join(scratch, "checkout-a");
  const checkoutB = join(scratch, "checkout-b");
  stageCleanSourceTree(checkoutA);
  stageCleanSourceTree(checkoutB);

  const buildA = buildIsolatedTree(checkoutA);
  const buildB = buildIsolatedTree(checkoutB);

  if (buildA.files.length === 0) {
    throw new Error("Clean build produced zero output artifacts.");
  }
  if (buildA.combinedDigest !== buildB.combinedDigest) {
    throw new Error(
      `Isolated clean build hash mismatch: A=${buildA.combinedDigest} B=${buildB.combinedDigest}`
    );
  }

  process.stdout.write(
    JSON.stringify(
      {
        mode: "two-isolated-clean-trees",
        reproducible: true,
        artifactCount: buildA.files.length,
        combinedOutputSha256: buildA.combinedDigest,
        artifacts: buildA.files
      },
      null,
      2
    ) + "\n"
  );
} finally {
  rmSync(TMP_BASE, { recursive: true, force: true });
}
