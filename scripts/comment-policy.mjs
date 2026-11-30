import { createHash } from "node:crypto";
import { relative } from "node:path";

const ownerApprovedExceptions = new Set();

export function approvedComment(source, file, comment, exceptions = ownerApprovedExceptions) {
  const path = relative(import.meta.dirname + "/..", file).replaceAll("\\", "/");
  const digest = createHash("sha256").update(source.slice(...comment.range)).digest("hex");
  const key = JSON.stringify([path, comment.loc.start.line, comment.loc.start.column, digest]);
  return exceptions.has(key);
}

export function commentBudget(files) {
  let nonblank = 0;
  let approved = 0;
  for (const { source, comments } of files) {
    nonblank += source.split(/\r\n|[\n\r\u2028\u2029]/u).filter(line => line.trim()).length;
    const lines = new Set();
    for (const comment of comments) {
      for (let line = comment.loc.start.line; line <= comment.loc.end.line; line += 1) {
        lines.add(line);
      }
    }
    approved += lines.size;
  }
  const limit = Math.floor(nonblank / 100);
  return { nonblank, approved, limit, ok: approved <= limit };
}
