import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { run } from "node:test";

const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit) throw new Error("Checkout mismatch");
execFileSync("git", ["diff", "--exit-code", "HEAD", "--", "."]);
const expected = JSON.parse(await readFile("verification/phase-02-fixture-inventory.json", "utf8"));
const cases = [];
for await (const event of run({ files: ["verification/phase-02-rehearsal.test.mjs"], isolation: "process" })) {
  if (event.type === "test:fail") throw new Error("Failed fixture: " + event.data.name);
  if (event.type === "test:pass" && event.data.details.type === "test") {
    const { name, skip, todo } = event.data;
    if (skip || todo) throw new Error("Unexecuted fixture: " + name);
    cases.push(name);
  }
}
if (!expected.length || new Set(expected).size !== expected.length ||
    JSON.stringify([...cases].sort()) !== JSON.stringify([...expected].sort())) throw new Error("Fixture inventory mismatch");
const effectiveConfig = {};
for (const path of ["packages/domain/src/index.ts", "scripts/lint.mjs", "verification/phase-02-rehearsal.test.mjs"]) {
  const bytes = execFileSync(process.execPath, ["node_modules/eslint/bin/eslint.js", "--print-config", path]);
  JSON.parse(bytes);
  effectiveConfig[path] = createHash("sha256").update(bytes).digest("hex");
}
const evidence = {
  commit, tree: execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim(),
  runId: process.env.GITHUB_RUN_ID ?? null, attempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
  effectiveConfig, cases
};
await writeFile("phase-02-receipt.json", JSON.stringify(evidence, null, 2) + "\n");
console.log("Verified " + cases.length + " inventoried fixtures at " + commit);
