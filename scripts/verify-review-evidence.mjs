import { createHash, createPublicKey, verify } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const required = new Map([
  ["R10", ["heldOutInputs", "acceptanceResults"]],
  ["R16", ["causalReview", "regressionResults"]],
  ["R17", ["lockedHypothesis", "baseFailure", "candidatePass"]],
  ["R18", ["approvedStatechart", "transitionResults", "implementationProvenance"]]
]);

function timestamp(value) {
  if (typeof value !== "string") return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
}

export function checkReviewEvidence(payload, signature, trustedKey, identity) {
  const key = createPublicKey(trustedKey);
  if (key.asymmetricKeyType !== "ed25519" || !verify(null, payload, key, signature)) {
    throw new Error("Review evidence signature is invalid.");
  }
  const receipt = JSON.parse(payload.toString("utf8"));
  if (!receipt || receipt.version !== 1 || !digest(identity.candidate) || !digest(identity.base) ||
      !digest(identity.policy) || receipt.candidate !== identity.candidate ||
      receipt.base !== identity.base || receipt.policy !== identity.policy ||
      !Array.isArray(receipt.reviews)) {
    throw new Error("Review evidence does not match the expected candidate, base, and policy.");
  }
  const findings = [];
  for (const [rule, fields] of required) {
    const matches = receipt.reviews.filter(review => review?.rule === rule);
    const review = matches[0];
    if (matches.length !== 1 || review.verdict !== "pass" ||
        !fields.every(field => digest(review.artifacts?.[field]))) {
      findings.push({ rule, reason: "Expected one passing signed review with all required artifact digests." });
      continue;
    }
    if (rule === "R17" && review.artifacts.baseFailure === review.artifacts.candidatePass) {
      findings.push({ rule, reason: "Base failure and candidate success require distinct receipts." });
    }
    if (rule === "R18" && !(timestamp(review.chartApprovedAt) < timestamp(review.implementationStartedAt))) {
      findings.push({ rule, reason: "Statechart approval must precede implementation." });
    }
  }
  return findings;
}

export async function checkReviewArtifacts(payload, directory) {
  const receipt = JSON.parse(payload.toString("utf8"));
  const findings = [];
  for (const review of receipt.reviews) {
    for (const field of required.get(review.rule) ?? []) {
      const hash = review.artifacts?.[field];
      if (!digest(hash)) throw new Error("Invalid artifact digest.");
      try {
        const path = join(directory, hash);
        const entry = await lstat(path);
        if (!entry.isFile()) throw new Error("Artifact must be a regular file.");
        const actual = createHash("sha256").update(await readFile(path)).digest("hex");
        if (actual !== hash) throw new Error("Artifact digest mismatch.");
      } catch (error) {
        findings.push({ rule: review.rule, field, reason: error.code === "ENOENT" ? "Artifact missing." : error.message });
      }
    }
  }
  return findings;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [receiptPath, signaturePath, keyPath, artifactDirectory, candidate, base, policy] = process.argv.slice(2);
  if (!receiptPath || !signaturePath || !keyPath || !artifactDirectory || !digest(candidate) || !digest(base) || !digest(policy)) {
    throw new Error("Usage: verify-review-evidence.mjs RECEIPT SIGNATURE TRUSTED_PUBLIC_KEY ARTIFACT_DIRECTORY CANDIDATE_SHA BASE_SHA POLICY_SHA");
  }
  const [payload, signature, trustedKey] = await Promise.all(
    [receiptPath, signaturePath, keyPath].map(path => readFile(path))
  );
  const findings = checkReviewEvidence(payload, signature, trustedKey, { candidate, base, policy });
  if (!findings.length) findings.push(...await checkReviewArtifacts(payload, artifactDirectory));
  console.log(JSON.stringify({ ok: findings.length === 0, findings }));
  if (findings.length) process.exitCode = 1;
}
