import { definePlugin, defineRule, type ESTree } from "@oxlint/plugins";

const MUTABLE = new Set(["Map", "Set", "WeakMap", "WeakSet"]);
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

const isRawEffect = (expr: ESTree.Expression): boolean => {
  if (expr.type !== "CallExpression" || isRunCall(expr)) {
    return false;
  }
  if (expr.callee.type !== "MemberExpression") {
    return false;
  }
  const prop = propOf(expr.callee);
  if (prop === "pipe") {
    return (
      expr.callee.object.type !== "Super" && isRawEffect(expr.callee.object)
    );
  }
  return (
    prop !== undefined &&
    !RUN.test(prop) &&
    expr.callee.object.type === "Identifier" &&
    expr.callee.object.name === "Effect"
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

const testReturnsPromise = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Reject bun:test callbacks returning a raw Effect." },
  },
  create(context) {
    return {
      CallExpression(node) {
        let name: string | undefined;
        if (node.callee.type === "Identifier") {
          name = node.callee.name;
        } else if (
          node.callee.type === "MemberExpression" &&
          node.callee.object.type === "Identifier"
        ) {
          name = node.callee.object.name;
        }
        if (name !== "test" && name !== "it") {
          return;
        }
        const cb = node.arguments.find(
          (arg): arg is ESTree.ArrowFunctionExpression | ESTree.Function =>
            arg.type === "ArrowFunctionExpression" ||
            arg.type === "FunctionExpression",
        );
        if (!cb?.body) {
          return;
        }
        if (cb.body.type !== "BlockStatement") {
          if (isRawEffect(cb.body)) {
            context.report({
              node: cb.body,
              message: "Wrap the returned Effect in Effect.runPromise(...).",
            });
          }
          return;
        }
        for (const stmt of cb.body.body) {
          if (
            stmt.type === "ReturnStatement" &&
            stmt.argument &&
            isRawEffect(stmt.argument)
          ) {
            context.report({
              node: stmt,
              message: "Wrap the returned Effect in Effect.runPromise(...).",
            });
          }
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
