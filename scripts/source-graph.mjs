import { isBuiltin } from "node:module";
import { resolve } from "node:path";
import ts from "typescript";

const layers = new Map([
  ["packages/domain", []],
  ["packages/contracts", ["packages/domain"]],
  ["packages/client", ["packages/contracts"]],
  ["apps/control-center", ["packages/client"]],
  ["apps/server", ["packages/domain", "packages/contracts"]],
  ["tests", ["packages/domain", "packages/contracts", "packages/client", "apps/server", "apps/control-center"]]
]);
const entryPoints = new Map([...layers.keys()].filter(layer => layer !== "tests").map(layer => [
  "@pipeline-ar/" + layer.split("/")[1], layer + "/src/index.ts"
]));
const layerOf = file => [...layers.keys()].find(layer => file.startsWith(layer + "/"));

export function checkSourceGraph(files) {
  const findings = [];
  const references = new Map();
  const edges = new Map([...files.keys()].map(file => [file, new Set()]));
  for (const [file, text] of files) {
    const fromLayer = layerOf(file);
    const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    function add(reference, node) {
      const name = reference && ts.isStringLiteralLike(reference) ? reference.text : undefined;
      if (name && isBuiltin(name) && ["apps/server", "tests"].includes(fromLayer)) return;
      let target = entryPoints.get(name);
      if (name?.startsWith(".")) {
        const path = resolve(import.meta.dirname, "..", file, "..", name);
        target = [...files.keys()].find(candidate =>
          resolve(import.meta.dirname, "..", candidate) === path.replace(/\.js$/u, ".ts"));
      }
      const targetLayer = target && layerOf(target);
      const allowed = targetLayer === fromLayer ||
        (layers.get(fromLayer)?.includes(targetLayer) && entryPoints.has(name));
      if (!allowed || !files.has(target)) {
        const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
        findings.push({ rule: "R04", file, line: line + 1, reference: name ?? "<dynamic>" });
      }
      if (files.has(target)) edges.get(file).add(target);
    }
    const effects = new Map();
    references.set(file, effects);
    function visit(node) {
      if (ts.isIdentifier(node) || ts.isStringLiteral(node)) {
        const rule = node.text === "useEffect" ? "R01" : node.text === "setTimeout" ? "R02" : undefined;
        const isAccess = ts.isIdentifier(node) || ts.isElementAccessExpression(node.parent);
        if (rule && isAccess) {
          const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
          effects.set(rule, { rule, file, line: line + 1 });
        }
      }
      if (ts.isCallExpression(node) && ts.isElementAccessExpression(node.expression) &&
          !ts.isStringLiteralLike(node.expression.argumentExpression)) {
        const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
        effects.set("R02", { rule: "R02", file, line: line + 1, reference: "<unresolved call>" });
      }
      if (fromLayer === "tests" && ts.isCallExpression(node)) {
        const callee = node.expression;
        const selector = ts.isPropertyAccessExpression(callee) ? callee.name.text :
          ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) ?
            callee.argumentExpression.text : undefined;
        const options = node.arguments.find(ts.isObjectLiteralExpression);
        const option = options?.properties.find(property =>
          property.name && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) &&
          ["skip", "only", "todo"].includes(property.name.text) &&
          (!ts.isPropertyAssignment(property) || property.initializer.kind !== ts.SyntaxKind.FalseKeyword));
        if (["skip", "only", "todo"].includes(selector) || option) {
          const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
          findings.push({ rule: "R12", file, line: line + 1, reference: option?.name.text ?? selector });
        }
      }
      if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) {
        add(node.moduleSpecifier, node);
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        add(node.moduleReference.expression, node);
      } else if (ts.isImportTypeNode(node)) {
        add(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined, node);
      } else if (ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
        add(node.arguments[0], node);
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }

  const finished = new Set();
  const active = new Set();
  function visit(file) {
    if (active.has(file)) {
      findings.push({ rule: "R05", cycle: [...active].slice([...active].indexOf(file)).concat(file) });
      return;
    }
    if (finished.has(file)) return;
    active.add(file);
    for (const target of edges.get(file)) visit(target);
    active.delete(file);
    finished.add(file);
  }
  for (const file of edges.keys()) visit(file);
  const reachable = new Set();
  function inspectUiDependency(file) {
    if (reachable.has(file)) return;
    reachable.add(file);
    findings.push(...references.get(file).values());
    for (const target of edges.get(file)) inspectUiDependency(target);
  }
  for (const file of files.keys()) {
    if (layerOf(file) === "apps/control-center") inspectUiDependency(file);
  }
  return findings;
}
