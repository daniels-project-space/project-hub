// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { allowedHubFunction } from "./hub-transport-contract";

describe("Hub browser capability inventory", () => {
  it("includes every statically referenced browser query, mutation and action", () => {
    const missing: string[] = [], dynamic: string[] = [];
    let seen = 0;
    function walk(directory: string) {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) { walk(file); continue; }
        if (!/\.[jt]sx?$/.test(file) || /\.test\.[jt]sx?$/.test(file)) continue;
        const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
        function visit(node: ts.Node) {
          if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
            const hook = node.expression.text;
            const kind = /^(useQuery|useHubQuery)$/.test(hook) ? "query" : /^(useMutation|useHubMutation)$/.test(hook) ? "mutation" : /^(useAction|useHubAction)$/.test(hook) ? "action" : undefined;
            if (kind) {
              seen++;
              const reference = node.arguments[0]?.getText(source) ?? "";
              const match = /^api\.([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/.exec(reference);
              if (!match) dynamic.push(`${file}: ${reference}`);
              else if (!allowedHubFunction(kind, `${match[1]}:${match[2]}`)) missing.push(`${file}: ${reference}`);
            }
          }
          ts.forEachChild(node, visit);
        }
        visit(source);
      }
    }
    walk(path.resolve(process.cwd(), "src"));
    expect(seen).toBeGreaterThan(100);
    expect(dynamic).toEqual([]);
    expect(missing).toEqual([]);
  });
});
