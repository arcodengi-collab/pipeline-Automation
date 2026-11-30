import { readFile } from "node:fs/promises";
import { run } from "node:test";

const [inventory, ...files] = process.argv.slice(2);
if (!inventory || !files.length) throw new Error("Usage: verify-test-inventory.mjs INVENTORY TEST_FILE...");
const required = JSON.parse(await readFile(inventory, "utf8"));
if (!Array.isArray(required) || !required.length || new Set(required).size !== required.length ||
    required.some(name => typeof name !== "string" || !name.trim())) {
  throw new Error("Invalid test inventory.");
}
const passed = new Map();
const rejected = [];
for await (const event of run({ files, isolation: "process" })) {
  if (event.type !== "test:pass" && event.type !== "test:fail") continue;
  const { name, skip, todo, details } = event.data;
  if (event.type === "test:fail" || skip || todo) rejected.push(name);
  else if (details?.type === "test") passed.set(name, (passed.get(name) ?? 0) + 1);
}
const missing = required.filter(name => passed.get(name) !== 1);
const unexpected = [...passed.keys()].filter(name => !required.includes(name));
const ok = !missing.length && !unexpected.length && !rejected.length;
console.log(JSON.stringify({ ok, rule: "R12", required: required.length, passed: passed.size, missing, unexpected, rejected }));
if (!ok) process.exitCode = 1;
