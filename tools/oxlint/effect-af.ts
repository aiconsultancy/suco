import { definePlugin, defineRule, type ESTree } from "@oxlint/plugins";

const MUTABLE = new Set(["Map", "Set", "WeakMap", "WeakSet"]);
const TESTS = new Set(["test", "it"]);
const RUN = /^run(?:Promise|Sync|Fork|Callback)/u;

const propOf = (node: ESTree.MemberExpression): string | undefined =>
  !node.computed && node.property.type === "Identifier"
    ? node.property.name
    : undefined;

const isRunCall = (expr: ESTree.Expression): boolean => {
  if (expr.type !== "CallExpression") {
    return false;
  }
  const { callee } = expr;
  if (callee.type === "MemberExpression") {
    const prop = propOf(callee);
    if (prop !== undefined && RUN.test(prop)) {
      return true;
    }
    if (prop === "pipe") {
      return expr.arguments.some(
        (arg) =>
          arg.type !== "SpreadElement" &&
          ((arg.type === "MemberExpression" && RUN.test(propOf(arg) ?? "")) ||
            isRunCall(arg)),
      );
    }
  }
  return false;
};

const isRawEffect = (expr: ESTree.Node): boolean => {
  if (expr.type === "CallExpression") {
    return !isRunCall(expr) && isRawEffect(expr.callee);
  }
  if (expr.type !== "MemberExpression") {
    return false;
  }
  const prop = propOf(expr);
  if (prop === "pipe") {
    return isRawEffect(expr.object);
  }
  return (
    prop !== undefined &&
    !RUN.test(prop) &&
    expr.object.type === "Identifier" &&
    expr.object.name === "Effect"
  );
};

const noModuleMutableState = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Disallow module-scope let/var and mutable containers.",
    },
  },
  create(context) {
    const check = (decl: ESTree.VariableDeclaration) => {
      if (decl.kind === "let" || decl.kind === "var") {
        context.report({
          node: decl,
          message: "Hold mutable state in a Layer Ref.",
        });
        return;
      }
      for (const item of decl.declarations) {
        if (
          item.init?.type === "NewExpression" &&
          item.init.callee.type === "Identifier" &&
          MUTABLE.has(item.init.callee.name)
        ) {
          context.report({
            node: item,
            message: `Own \`new ${item.init.callee.name}()\` in a Layer with Ref.`,
          });
        }
      }
    };
    return {
      Program(node) {
        for (const stmt of node.body) {
          if (stmt.type === "VariableDeclaration") {
            check(stmt);
          } else if (
            stmt.type === "ExportNamedDeclaration" &&
            stmt.declaration?.type === "VariableDeclaration"
          ) {
            check(stmt.declaration);
          }
        }
      },
    };
  },
});

const isTest = (callee: ESTree.Expression | ESTree.Super): boolean => {
  // `test.each(rows)(name, run)` has a call as its callee.
  if (callee.type === "CallExpression") {
    return isTest(callee.callee);
  }
  if (callee.type === "MemberExpression") {
    return isTest(callee.object) || TESTS.has(propOf(callee) ?? "");
  }
  return callee.type === "Identifier" && TESTS.has(callee.name);
};

const testReturnsPromise = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Reject bun:test callbacks returning a raw Effect." },
  },
  create(context) {
    const check = (run: ESTree.Node, result: ESTree.Node | null) => {
      const isRun =
        run.parent?.type === "CallExpression" && isTest(run.parent.callee);
      if (isRun && result !== null && isRawEffect(result)) {
        context.report({
          node: result,
          message: "Wrap the returned Effect in Effect.runPromise(...).",
        });
      }
    };
    return {
      ArrowFunctionExpression(node) {
        check(node, node.body);
      },
      ReturnStatement(node) {
        let run: ESTree.Node | null = node.parent;
        while (run !== null && !run.type.includes("Function")) {
          run = run.parent;
        }
        if (run !== null) {
          check(run, node.argument);
        }
      },
    };
  },
});

export default definePlugin({
  meta: { name: "effect-af" },
  rules: {
    "no-module-mutable-state": noModuleMutableState,
    "test-returns-promise": testReturnsPromise,
  },
});
