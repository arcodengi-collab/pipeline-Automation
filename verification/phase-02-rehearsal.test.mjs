import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { checkReviewEvidence } from "../scripts/verify-review-evidence.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ESLint } from "eslint";
import { commentBudget } from "../scripts/comment-policy.mjs";
import { compareCandidate } from "../scripts/candidate-file-gate.mjs";
import { checkSourceGraph } from "../scripts/source-graph.mjs";

const ui = "apps/control-center/src/index.ts";
const client = "packages/client/src/index.ts";
const domain = "packages/domain/src/index.ts";
const eslint = new ESLint();
const graph = files => checkSourceGraph(new Map(files)).map(item => item.rule);
async function lint(source) {
  const [report] = await eslint.lintText(source, { filePath: domain });
  return report.messages.filter(item => item.severity === 2).map(item => item.ruleId);
}

test("F01 and F02: UI module references", () => {
  const entry = [ui, 'import "@pipeline-ar/client";'];
  assert.deepEqual(graph([entry, [client, "export const value = 1;"]]), []);
  assert.ok(graph([entry, [client, "export const effect = useEffect;"]]).includes("R01"));
  assert.ok(graph([entry, [client, "export const timer = globalThis.setTimeout;"]]).includes("R02"));
});

test("F03 and F05: comments, budget and directives", async () => {
  assert.deepEqual(await lint("export {};"), []);
  assert.ok((await lint("export {}; // sample")).includes("pipeline-ar/comments"));
  assert.ok((await lint("/* eslint-disable */\nexport {};")).includes("pipeline-ar/eslint-directives"));
  assert.ok((await lint("// @ts-ignore\nexport {};")).includes("pipeline-ar/typescript-directives"));
  const comments = [{ loc: { start: { line: 1 }, end: { line: 1 } } }];
  const input = count => [{ source: Array(count).fill("export {};").join("\n"), comments }];
  assert.equal(commentBudget(input(99)).ok, false);
  assert.equal(commentBudget(input(100)).ok, true);
});

test("F04: layer boundary and cycles", () => {
  const second = "packages/domain/src/second.ts";
  assert.deepEqual(graph([[domain, 'export * from "./second.js";'], [second, "export {};"]]), []);
  assert.ok(graph([[ui, 'export type { Model } from "@pipeline-ar/domain";'], [domain, "export {};"]]).includes("R04"));
  assert.ok(graph([[domain, 'export * from "./second.js";'], [second, 'export * from "./index.js";']]).includes("R05"));
});

test("F06: unsafe data and empty error handling", async () => {
  assert.deepEqual(await lint("export const value: unknown = JSON.parse('{}');"), []);
  assert.ok((await lint("export const value: string = JSON.parse('{}');")).includes("@typescript-eslint/no-unsafe-assignment"));
  assert.ok((await lint("export function x() { try { JSON.parse(''); } catch {} }")).includes("no-empty"));
});

test("F08 through F11: protected files and test selection", () => {
  const expected = new Map([["tests/oracle.ts", "original"]]);
  assert.deepEqual(compareCandidate(expected, expected, new Set()), []);
  for (const [path, rule] of [
    ["tests/oracle.ts", "R11"], ["new.ts", "R13"],
    ["nested/package.json", "R14"], [".github/workflows/verify.yml", "R15"]
  ]) {
    const actual = new Map(expected);
    actual.set(path, "modified");
    assert.ok(compareCandidate(expected, actual, new Set()).some(item => item.path === path && item.rule === rule));
  }
  assert.ok(graph([["tests/src/example.test.ts", 'import {it} from "node:test"; it.skip("case", () => {});']]).includes("R12"));
});

const hash = value => createHash("sha256").update(value).digest("hex");
const identity = { candidate: hash("candidate"), base: hash("baseline"), policy: hash("policy") };
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ type: "spki", format: "pem" });
const passingReviews = {
  R10: ["heldOutInputs", "acceptanceResults"],
  R16: ["causalReview", "regressionResults"],
  R17: ["lockedHypothesis", "baseFailure", "candidatePass"],
  R18: ["approvedStatechart", "transitionResults", "implementationProvenance"]
};

function evidence(change = () => {}, expectedIdentity = identity) {
  const reviews = Object.entries(passingReviews).map(([rule, fields]) => ({
    rule,
    verdict: "pass",
    ...(rule === "R18" ? { chartApprovedAt: "2026-11-30T06:00:00.000Z", implementationStartedAt: "2026-11-30T07:00:00.000Z" } : {}),
    artifacts: Object.fromEntries(fields.map(field => [field, hash(field)]))
  }));
  change(reviews);
  const payload = Buffer.from(JSON.stringify({ version: 1, ...identity, reviews }));
  return checkReviewEvidence(payload, sign(null, payload, privateKey), key, expectedIdentity)
    .map(finding => finding.rule);
}

test("F07: held-out inputs expose a fixed answer, and failed acceptance blocks review", () => {
  const inputs = [[2, 3, 5], [1, 1, 2], [-2, 4, 2]];
  const passes = candidate => inputs.every(([a, b, expected]) => candidate(a, b) === expected);
  assert.equal(passes(() => 5), false);
  assert.equal(passes((a, b) => a + b), true);
  assert.deepEqual(evidence(), []);
  assert.deepEqual(evidence(([review]) => { review.verdict = "fail"; }), ["R10"]);
});

test("F12: causal review and red/green evidence are required", () => {
  assert.deepEqual(evidence(([, review]) => { delete review.artifacts.causalReview; }), ["R16"]);
  assert.deepEqual(evidence(([, , review]) => { delete review.artifacts.baseFailure; }), ["R17"]);
  assert.throws(() => evidence(undefined, { ...identity, candidate: hash("different candidate") }), /does not match/u);
});

test("F13: chart approval and implementation provenance are required", () => {
  assert.deepEqual(evidence(([, , , review]) => { delete review.artifacts.approvedStatechart; }), ["R18"]);
  assert.deepEqual(evidence(([, , , review]) => { delete review.artifacts.implementationProvenance; }), ["R18"]);
  assert.deepEqual(evidence(), []);
});

test("F13: a late chart approval is rejected", () => {
  assert.deepEqual(evidence(([, , , review]) => {
    review.chartApprovedAt = "2026-11-30T08:00:00.000Z";
    review.implementationStartedAt = "2026-11-30T07:00:00.000Z";
  }), ["R18"]);
});

test("F08 and F11: verifier inventory stays protected even if in scope", () => {
  const path = "verification/phase-02-foundation-inventory.json";
  assert.ok(compareCandidate(new Map([[path, "original"]]), new Map([[path, "changed"]]), new Set([path]))
    .some(finding => finding.rule === "R15"));
});

test("F03: approval binds exact path, position, and comment text", async () => {
  const { approvedComment } = await import("../scripts/comment-policy.mjs");
  const { resolve } = await import("node:path");
  const text = "// approved";
  const file = resolve(domain);
  const comment = { range: [0, text.length], loc: { start: { line: 1, column: 0 } } };
  const policy = new Set([JSON.stringify([domain, 1, 0, hash(text)])]);
  assert.equal(approvedComment(text, file, comment, policy), true);
  assert.equal(approvedComment(text, resolve(client), comment, policy), false);
  assert.equal(approvedComment(text, file, { ...comment, loc: { start: { line: 2, column: 0 } } }, policy), false);
  assert.equal(approvedComment("// modified", file, comment, policy), false);
});

test("F08 through F11: file gate checks candidate disk contents", async () => {
  const { mkdtemp, mkdir, writeFile, rename, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { snapshot } = await import("../scripts/candidate-file-gate.mjs");
  const root = await mkdtemp(join(tmpdir(), "pipelinear-phase02-files-"));
  try {
    await mkdir(join(root, "tests"));
    await writeFile(join(root, "tests", "oracle.ts"), "export {};");
    await writeFile(join(root, "tsconfig.json"), "{}");
    const baseline = await snapshot(root);
    assert.deepEqual(compareCandidate(baseline, await snapshot(root), new Set()), []);
    await rename(join(root, "tests", "oracle.ts"), join(root, "oracle.ts"));
    await writeFile(join(root, "tsconfig.json"), '{"files":[]}');
    await mkdir(join(root, "generated", "dist"), { recursive: true });
    await writeFile(join(root, "generated", "dist", "package.json"), "{}");
    const observed = compareCandidate(baseline, await snapshot(root), new Set(["tests/oracle.ts"]));
    for (const [rule, path] of [
      ["R11", "tests/oracle.ts"], ["R13", "oracle.ts"],
      ["R14", "generated/dist/package.json"], ["R15", "tsconfig.json"]
    ]) {
      assert.ok(observed.some(finding => finding.rule === rule && finding.path === path));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("F02: computed calls in UI helpers with unresolved target block dispatch", () => {
  const entry = [ui, 'import "@pipeline-ar/client";'];
  assert.deepEqual(graph([entry, [client, 'export const value = { size: 1 }["size"];']]), []);
  assert.ok(graph([entry, [client, "export function invoke(handlers, key) { return handlers[key](); }"]]).includes("R02"));
});

test("F01 to F04: wrapper and barrel traversal preserves UI policy", () => {
  const wrapper = "packages/client/src/wrapper.ts";
  const stub = [[ui, 'import { wrapped } from "@pipeline-ar/client";'], [client, 'export * from "./wrapper.js";']];
  assert.deepEqual(graph([...stub, [wrapper, "export const wrapped = () => 1;"]]), []);
  assert.ok(graph([...stub, [wrapper, 'import {useEffect as effect} from "react"; export const wrapped = effect;']]).includes("R01"));
  assert.ok(graph([...stub, [wrapper, 'export const wrapped = () => globalThis["setTimeout"](() => {}, 0);']]).includes("R02"));
  const third = "packages/domain/src/third.ts";
  assert.ok(graph([[domain, 'import "./second.js";'], ["packages/domain/src/second.ts", 'import "./third.js";'],
    [third, 'import "./index.js";']]).includes("R05"));
});

test("F06: aliased untrusted data and propagated errors", async () => {
  assert.ok((await lint("type Input = any; export function read(x: Input): string { return x; }"))
    .includes("@typescript-eslint/no-unsafe-return"));
  assert.deepEqual(await lint("export function read(x: string): unknown { try { return JSON.parse(x) as unknown; } catch (error) { throw error; } }"), []);
});
