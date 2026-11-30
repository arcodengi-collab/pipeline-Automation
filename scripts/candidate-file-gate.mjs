import { createHash } from "node:crypto";
import { readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";


export async function snapshot(root) {
  const entries = new Map();
  async function visit(directory, prefix) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = prefix + item.name;
      const absolute = join(directory, item.name);
      if (item.isSymbolicLink()) throw new Error("R13: Symbolic link in candidate: " + path);
      if (!prefix && item.isDirectory() && item.name === ".git") continue;
      if (item.isDirectory()) await visit(absolute, path + "/");
      else if (item.isFile()) entries.set(path, createHash("sha256").update(await readFile(absolute)).digest("hex"));
      else throw new Error("R13: Unsupported candidate entry: " + path);
    }
  }
  await visit(root, "");
  return entries;
}

export function compareCandidate(expected, actual, allowed) {
  const findings = [];
  for (const path of new Set([...expected.keys(), ...actual.keys()])) {
    if (expected.get(path) === actual.get(path)) continue;
    const protection = [
      [path.startsWith("tests/"), "R11"],
      [/(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/u.test(path) || /(?:^|\/)node_modules\//u.test(path), "R14"],
      [/^(?:\.github\/|scripts\/|verification\/|eslint\.config\.)|(?:^|\/)tsconfig[^/]*\.json$/u.test(path), "R15"],
      [/(?:\/|^)(?:\.gitignore|\.npmrc)$/u.test(path), "R15"]
    ].filter(([matches]) => matches).map(([, rule]) => rule);
    if (!allowed.has(path)) protection.push("R13");
    for (const rule of new Set(protection)) findings.push({ rule, path });
  }
  return findings;
}

async function verify(candidate, manifest) {
  const root = await realpath(candidate);
  const baseline = await realpath(manifest);
  const location = relative(root, baseline);
  if (!isAbsolute(location) && !location.startsWith(".." + (process.platform === "win32" ? "\\" : "/"))) {
    throw new Error("Trusted manifest must be outside the candidate.");
  }
  const input = JSON.parse(await readFile(baseline, "utf8"));
  if (!Array.isArray(input.allowedPaths) || !input.files || Array.isArray(input.files) ||
      Object.values(input.files).some(hash => !/^[a-f0-9]{64}$/u.test(hash))) {
    throw new Error("Invalid trusted manifest.");
  }
  return compareCandidate(new Map(Object.entries(input.files)), await snapshot(root), new Set(input.allowedPaths));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [candidate, manifest] = process.argv.slice(2);
  if (!candidate || !manifest) throw new Error("Usage: candidate-file-gate.mjs CANDIDATE TRUSTED_MANIFEST");
  const findings = await verify(candidate, manifest);
  console.log(JSON.stringify({ ok: !findings.length, findings }, null, 2));
  if (findings.length) process.exitCode = 1;
}
