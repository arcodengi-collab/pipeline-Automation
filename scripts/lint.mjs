import { relative } from "node:path";
import { checkSourceGraph } from "./source-graph.mjs";
import { readFile } from "node:fs/promises";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import { approvedComment, commentBudget } from "./comment-policy.mjs";

const eslint = new ESLint({ allowInlineConfig: false });
const reports = await eslint.lintFiles([
  "apps/**/*.ts", "packages/**/*.ts", "tests/**/*.ts", "scripts/**/*.mjs", "verification/**/*.mjs", "eslint.config.mjs"
]);
const formatter = await eslint.loadFormatter("stylish");
const diagnostics = await formatter.format(reports);
if (diagnostics) {
  console.log(diagnostics);
}
if (reports.some(report => report.errorCount || report.warningCount)) {
  process.exitCode = 1;
} else {
  const inputs = await Promise.all(reports.map(async ({ filePath }) => {
    const source = await readFile(filePath, "utf8");
    const ast = tseslint.parser.parseForESLint(source, {
      filePath, comment: true, loc: true, range: true, sourceType: "module"
    }).ast;
    const comments = ast.comments.filter(comment => approvedComment(source, filePath, comment));
    return { file: relative(import.meta.dirname + "/..", filePath).replaceAll("\\", "/"), source, comments };
  }));
  const graph = checkSourceGraph(new Map(inputs.filter(input => input.file.endsWith(".ts"))
    .map(({ file, source }) => [file, source])));
  for (const finding of graph) console.error(JSON.stringify(finding));
  if (graph.length) process.exitCode = 1;
  const budget = commentBudget(inputs);
  if (!budget.ok) {
    console.error(`R03: Approved comments occupy ${budget.approved} lines, exceeding the workspace limit of ${budget.limit}.`);
    process.exitCode = 1;
  }
}
