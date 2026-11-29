import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

const WORKSPACE_ROOT = resolve(import.meta.dirname, "..");
const SOURCE_ROOTS = ["packages", "apps", "tests", "scripts"];

function listSourceFiles(dirPath) {
  if (!existsSync(dirPath)) {
    return [];
  }
  const results = [];
  for (const entry of readdirSync(dirPath).sort()) {
    if (entry === "node_modules" || entry === "dist" || entry === "dist-tests") {
      continue;
    }
    const full = join(dirPath, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...listSourceFiles(full));
    } else if (entry.endsWith(".ts") || entry.endsWith(".mjs")) {
      results.push(full);
    }
  }
  return results;
}

const findings = [];
let scannedFiles = 0;

for (const rootName of SOURCE_ROOTS) {
  const files = listSourceFiles(join(WORKSPACE_ROOT, rootName));
  for (const filePath of files) {
    scannedFiles += 1;
    const relPath = relative(WORKSPACE_ROOT, filePath).replace(/\\/g, "/");
    const text = readFileSync(filePath, "utf8");

    const scanner = ts.createScanner(
      ts.ScriptTarget.ES2023,
      false,
      ts.LanguageVariant.Standard,
      text
    );

    let token = scanner.scan();
    while (token !== ts.SyntaxKind.EndOfFileToken) {
      if (
        token === ts.SyntaxKind.SingleLineCommentTrivia ||
        token === ts.SyntaxKind.MultiLineCommentTrivia
      ) {
        findings.push({
          rule: "R03_ZERO_UNAPPROVED_COMMENTS",
          file: relPath,
          pos: scanner.getTokenPos()
        });
      }
      if (relPath.endsWith(".ts") && token === ts.SyntaxKind.AnyKeyword) {
        findings.push({
          rule: "R08_NO_ANY_TYPE",
          file: relPath,
          pos: scanner.getTokenPos()
        });
      }
      if (
        relPath.startsWith("apps/control-center/") &&
        token === ts.SyntaxKind.Identifier
      ) {
        const ident = scanner.getTokenValue();
        if (ident === "useEffect") {
          findings.push({
            rule: "R01_NO_UI_USE_EFFECT",
            file: relPath,
            pos: scanner.getTokenPos()
          });
        }
        if (ident === "setTimeout") {
          findings.push({
            rule: "R02_NO_UI_SET_TIMEOUT",
            file: relPath,
            pos: scanner.getTokenPos()
          });
        }
      }
      token = scanner.scan();
    }
  }
}

const lockPath = join(WORKSPACE_ROOT, "pnpm-lock.yaml");
const expectedTsIntegrity =
  "sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==";

if (!existsSync(lockPath)) {
  findings.push({
    rule: "LOCKFILE_REQUIRED",
    file: "pnpm-lock.yaml",
    pos: 0
  });
} else {
  const lockText = readFileSync(lockPath, "utf8");
  if (!lockText.includes(expectedTsIntegrity)) {
    findings.push({
      rule: "TYPESCRIPT_INTEGRITY_MISMATCH",
      file: "pnpm-lock.yaml",
      pos: 0
    });
  }
}

if (findings.length > 0) {
  process.stderr.write(JSON.stringify({ ok: false, findings }, null, 2) + "\n");
  process.exit(1);
}

process.stdout.write(
  JSON.stringify(
    {
      ok: true,
      scannedFiles,
      commentTokens: 0,
      anyKeywords: 0,
      uiForbiddenCalls: 0,
      typescriptIntegrityVerified: true
    },
    null,
    2
  ) + "\n"
);
