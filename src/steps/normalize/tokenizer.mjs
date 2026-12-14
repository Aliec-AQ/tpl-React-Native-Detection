// Turns the statements of one function (or a module's top level) into canonical tokens. "Canonical"
// means the tokens survive a rebuild of the same code, so what gets dropped or rewritten is what changes
// between builds:
//
//   - a function's kind, name and host (declaration, expression, arrow, method, assignment target) are
//     dropped. It becomes ONE placeholder token ("F2a" = 2 parameters, async) and is tokenized separately.
//   - local identifiers become $0, $1, ... in order of first appearance, restarting at EVERY statement, so
//     an inserted or removed statement doesn't renumber the locals of the ones after it
//   - well-known runtime globals stay as g:<name> (see globals.mjs); property names stay as .<name>
//   - JSX attribute names are property names (.<name>); JSX element names are locals
//   - literals stay: S:<string>, N:<number>, R:<regex>, T:<template text>, true, false, null
//     (strings that look like Metro module ids, "module_123", become S:MOD)
//   - any other node becomes "<NodeType>/<child count>", plus its operator if it has one
//   - let / const / var, comments and Metro module ids give no token
//
// Example: `function f(a) { return a.length + 1 }` gives the function's own tokens
//   F1  ReturnStatement/1  BinaryExpression/2:+  MemberExpression/2  $0  .length  N:1  |

import { GLOBALS } from "./globals.mjs";

// Marks the end of a statement in a token list.
export const STATEMENT_END = "|";

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression",
  "ObjectMethod", "ClassMethod", "ClassPrivateMethod"
]);

const METHOD_TYPES = new Set(["ObjectMethod", "ClassMethod", "ClassPrivateMethod"]);

// Nodes whose `key` field is a property name rather than an expression.
const NODES_WITH_PROPERTY_KEY = new Set([
  "ObjectProperty", "ObjectMethod", "ClassMethod", "ClassProperty",
  "ClassPrivateProperty", "ClassPrivateMethod", "ClassAccessorProperty"
]);

const NODES_WITH_OPERATOR = new Set([
  "BinaryExpression", "LogicalExpression", "AssignmentExpression", "UnaryExpression"
]);

const MEMBER_ACCESS_TYPES = new Set(["MemberExpression", "OptionalMemberExpression"]);

// Nodes that produce no token and whose children are not visited.
const IGNORED_TYPES = new Set(["EmptyStatement", "Directive", "DirectiveLiteral"]);

// Fields of a Babel node that are not child nodes: positions, comments, type annotations, ...
const NON_CHILD_FIELDS = new Set([
  "type", "loc", "start", "end", "extra", "range",
  "leadingComments", "trailingComments", "innerComments", "comments",
  "errors", "tokens", "directives", "interpreter",
  "typeAnnotation", "typeParameters", "returnType", "predicate"
]);

const METRO_MODULE_ID = /^module_\d+$/;
const IDENTIFIER_NAME = /^[A-Za-z_$][\w$]*$/;
const MAX_STRING_LENGTH = 200; // longer strings are cut, and their length is appended

// Placeholder for a function in its parent's tokens, and the first token of its own list: F<params>[a][g].
export function functionHeader(fn) {
  return `F${fn.params.length}${fn.async ? "a" : ""}${fn.generator ? "g" : ""}`;
}

// The statements of a function body. An arrow's expression body counts as `{ return <expression> }`.
export function functionStatements(fn) {
  if (fn.body.type === "BlockStatement") return fn.body.body;
  return [{ type: "ReturnStatement", argument: fn.body }];
}

// Strips import / export syntax: imports and empty statements vanish, and `export const x = ...` and
// `export default function ...` become the plain declaration.
export function unwrapModuleSyntax(statements) {
  const result = [];
  for (const statement of statements) {
    switch (statement.type) {
      case "ImportDeclaration":
      case "ExportAllDeclaration":
      case "EmptyStatement":
        break;
      case "ExportNamedDeclaration":
      case "ExportDefaultDeclaration":
        if (statement.declaration) result.push(statement.declaration);
        break;
      default:
        result.push(statement);
    }
  }
  return result;
}

// Tokens standing for a function in its parent's list. Methods first get the tokens of the property they
// define, so `{ a() {} }` and `{ a: function () {} }` give the same tokens.
function pushFunctionPlaceholder(fn, tokens) {
  if (METHOD_TYPES.has(fn.type)) {
    const accessor = fn.kind && fn.kind !== "method" && fn.kind !== "constructor" ? ":" + fn.kind : "";
    const nodeType = fn.type === "ObjectMethod" ? "ObjectProperty" : fn.type;
    tokens.push(`${nodeType}/2${fn.computed ? "c" : ""}${accessor}`);
    tokens.push(methodKeyToken(fn));
  }
  tokens.push(functionHeader(fn));
}

function methodKeyToken(method) {
  if (method.computed) return "[c]";

  const key = method.key;
  switch (key.type) {
    case "Identifier":
      return "." + key.name;
    case "StringLiteral":
      return IDENTIFIER_NAME.test(key.value) ? "." + key.value : "S:" + key.value.slice(0, MAX_STRING_LENGTH);
    case "NumericLiteral":
      return "N:" + key.value;
    case "PrivateName":
      return "#" + (key.id?.name ?? "");
    default:
      return "[k]";
  }
}

// True when `node` (stored in `parent[field]`) is a property name: `a.NAME`, `{ NAME: 1 }`, `class { NAME() {} }`.
function isPropertyName(parent, field) {
  if (!parent) return false;
  if (field === "property") return MEMBER_ACCESS_TYPES.has(parent.type) && !parent.computed;
  if (field === "key") return !parent.computed && NODES_WITH_PROPERTY_KEY.has(parent.type);
  return false;
}

function identifierToken(node, parent, field, locals) {
  if (isPropertyName(parent, field)) return "." + node.name;
  if (GLOBALS.has(node.name)) return "g:" + node.name;

  if (!locals.has(node.name)) locals.set(node.name, locals.size);
  return "$" + locals.get(node.name);
}

function stringToken(node, parent, field) {
  const value = node.value;
  if (isPropertyName(parent, field) && IDENTIFIER_NAME.test(value)) return "." + value; // { "name": 1 } is { name: 1 }
  if (METRO_MODULE_ID.test(value)) return "S:MOD";
  return "S:" + (value.length > MAX_STRING_LENGTH ? value.slice(0, MAX_STRING_LENGTH) + value.length : value);
}

// A JSX attribute name is a property name (`<X colors={c}/>` sets props.colors), as is the right side of `<A.B>`.
// An element name is a variable of the decompiled code, so it is numbered like any local.
function jsxIdentifierToken(node, parent, field, locals) {
  if (parent?.type === "JSXAttribute" || (parent?.type === "JSXMemberExpression" && field === "property")) return "." + node.name;
  return identifierToken(node, null, "", locals);
}

// The token of a leaf node, or null if `node` isn't one.
function leafToken(node, parent, field, locals) {
  switch (node.type) {
    case "Identifier": return identifierToken(node, parent, field, locals);
    case "StringLiteral": return stringToken(node, parent, field);
    case "NumericLiteral": return "N:" + node.value;
    case "BigIntLiteral": return "N:" + node.value + "n";
    case "BooleanLiteral": return node.value ? "true" : "false";
    case "NullLiteral": return "null";
    case "RegExpLiteral": return `R:${node.pattern}/${node.flags}`;
    case "TemplateElement": return "T:" + (node.value.cooked ?? node.value.raw);
    case "JSXIdentifier": return jsxIdentifierToken(node, parent, field, locals);
    default: return null;
  }
}

// Child nodes of `node` in source order, each with the name of the field holding it.
function childNodes(node) {
  const children = [];
  for (const field in node) {
    if (NON_CHILD_FIELDS.has(field)) continue;

    const value = node[field];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item.type === "string") children.push({ node: item, field });
      }
    } else if (value && typeof value.type === "string") {
      children.push({ node: value, field });
    }
  }
  return children;
}

// "<NodeType>/<child count>", plus what tells nodes of one type apart: the operator, `c` for computed access.
function nodeToken(node, childCount) {
  let token = `${node.type}/${childCount}`;

  if (NODES_WITH_OPERATOR.has(node.type)) {
    token += ":" + node.operator;
  } else if (node.type === "UpdateExpression") {
    token += ":" + node.operator + (node.prefix ? "p" : "");
  } else if ((MEMBER_ACCESS_TYPES.has(node.type) || node.type === "ObjectProperty") && node.computed) {
    token += "c";
  }
  return token;
}

// Appends the tokens of one statement to `tokens`. Functions inside it are not entered: each becomes a
// placeholder and is added to `nestedFunctions`, in source order, to be tokenized on its own.
// Iterative on purpose: a deeply nested AST would overflow the stack of a recursive walk.
export function tokenizeStatement(statement, tokens, nestedFunctions) {
  const locals = new Map(); // local name -> number, for this statement only
  const pending = [{ node: statement, parent: null, field: "" }];

  while (pending.length > 0) {
    const { node, parent, field } = pending.pop();

    if (FUNCTION_TYPES.has(node.type)) {
      pushFunctionPlaceholder(node, tokens);
      nestedFunctions.push(node);
      continue;
    }

    if (IGNORED_TYPES.has(node.type)) continue;

    const leaf = leafToken(node, parent, field, locals);
    if (leaf !== null) {
      tokens.push(leaf);
      continue;
    }

    const children = childNodes(node);
    tokens.push(nodeToken(node, children.length));

    // The stack is last-in-first-out: pushing the children in reverse visits them in source order.
    for (let i = children.length - 1; i >= 0; i--) {
      pending.push({ node: children[i].node, parent: node, field: children[i].field });
    }
  }
}
