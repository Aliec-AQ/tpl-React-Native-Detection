// Canonical token lists for every function of a module. No file access, so it runs in a worker thread
// (see pool.mjs). The token rules are in tokenizer.mjs.
//
//   const { topLevel, functions, stats } = normalizeSource(text, babel);
//
//   topLevel   tokens of the module's own statements (nested functions appear as placeholders)
//   functions  one token list per function, nested ones included, breadth first: the top level's functions,
//              then the ones found inside those, and so on

import {
  STATEMENT_END, functionHeader, functionStatements, tokenizeStatement, unwrapModuleSyntax
} from "./tokenizer.mjs";

// Bump when the tokens for the same code change (new rule, different format): stored fingerprints from an
// older version can't be compared with new ones.
export const NORMALIZER_VERSION = 7; // 5: modules that need repairDecompilerOutput() now parse; 6: and bare `yield` operands; 7: JSX attribute names kept as .<name>

// Babel plugin sets, tried in order. Plain JavaScript first; the others only run for a module the earlier
// ones rejected ("This experimental syntax requires enabling one of the following parser plugin(s): ...").
// "flow" and "typescript" can't be enabled together.
export const PARSER_PLUGIN_SETS = [[], ["jsx"], ["flow", "jsx"], ["typescript"], ["typescript", "jsx"]];

// Decompiled code isn't always valid, so the parser is tolerant: it recovers from errors and accepts
// return / await / super / import / export anywhere. For each plugin set it tries "module", then "script".
// If nothing parses it throws the error that got furthest into the text, with the line it stopped at: the
// plain-JavaScript attempt fails first, on anything, so its message ("requires jsx / flow / typescript")
// says little about why the module really can't be parsed. `babel` is { parse }, see parser.mjs.
export function parseModule(text, babel) {
  const options = (sourceType, plugins) => ({
    sourceType,
    plugins,
    errorRecovery: true,
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
    allowNewTargetOutsideFunction: true,
    allowSuperOutsideMethod: true,
    allowUndeclaredExports: true,
    allowImportExportEverywhere: true,
    createParenthesizedExpressions: false,
    attachComment: false,
    ranges: false,
    tokens: false
  });

  const attempt = (source) => {
    let furthest = null;
    for (const plugins of PARSER_PLUGIN_SETS) {
      for (const sourceType of ["module", "script"]) {
        try {
          return { ast: babel.parse(source, options(sourceType, plugins)) };
        } catch (error) {
          if (!furthest || (error.pos ?? 0) > (furthest.error.pos ?? 0)) furthest = { error, plugins };
        }
      }
    }
    return { furthest };
  };

  const first = attempt(text);
  if (first.ast) return first.ast;

  // Second chance, for decompiler output that is not valid JavaScript. If it still fails, the error is the one
  // of the repaired text: the problems already fixed are gone from the message, so what is left is what to fix next.
  const repaired = repairDecompilerOutput(text);
  if (repaired !== text) {
    const second = attempt(repaired);
    if (second.ast) return second.ast;
    return fail(second.furthest, repaired);
  }
  return fail(first.furthest, text);

  function fail(furthest, source) {
    throw parseFailure(furthest, source);
  }
}

// Things hermes-decomp prints that are not JavaScript. Each repair only touches text that is invalid anyway, and
// all of them run only for a module the parser rejected, so valid modules are never changed.
//   keyed fragments   `< key={i}>...</>`           (see repairKeyedFragments)
//   `@@` in a name    `function f(name@@)`          the decompiler's marker for a renamed variable; becomes `_`
//   reserved word     `export const void = _void;`  as a binding name; gets a trailing `_`
//   `get` in JSX      `<get A.B>x</get A.B>`        the decompiler's note for a getter; `get ` is removed
//   bare `yield`      `"a" + yield f()`, `!yield g()`  (an awaited value inside an expression); put in parentheses
export function repairDecompilerOutput(text) {
  return repairYieldOperands(repairGetTags(repairReservedBindings(repairAtSigns(repairKeyedFragments(text)))));
}

// `@` can't appear in code outside strings, comments and regexes, so each one found outside a string is made `_`.
// Line by line: a string that spans lines is not tracked, which only matters for an `@` inside it.
export function repairAtSigns(text) {
  if (!text.includes("@")) return text;
  return text.split("\n").map((line) => {
    if (!line.includes("@")) return line;
    let out = "";
    let quote = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        out += ch;
        if (ch === "\\" && i + 1 < line.length) out += line[++i];
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        out += ch;
      } else {
        out += ch === "@" ? "_" : ch;
      }
    }
    return out;
  }).join("\n");
}

// A word the language reserves, used as the name of a variable, function or class.
const RESERVED_BINDING = /\b(const|let|var|function|class)(\s+)(void|delete|typeof|new|in|instanceof|default|enum|null|true|false|if|else|for|while|do|switch|case|break|continue|return|try|catch|finally|throw|with|import|export|super|this)(?![\w$])/g;

export function repairReservedBindings(text) {
  return text.replace(RESERVED_BINDING, "$1$2$3_");
}

const GET_TAG = /<(\/?)get\s+(?=[A-Za-z_$])/g;

export function repairGetTags(text) {
  return text.includes("<") ? text.replace(GET_TAG, "<$1") : text;
}

// hermes-decomp prints a keyed fragment without its element type: `< key={i}>...</>`. That isn't JSX (a
// fragment can't have attributes), so it is given a name and the matching `</>` closes that name instead:
// `<Fragment key={i}>...</Fragment>`. Only lines holding that pattern are touched, and only when their tags
// pair up (the decompiler prints a JSX expression on one line).
const KEYED_FRAGMENT = /<\s+[A-Za-z_$][\w$-]*=(?=[{"'])/;
const JSX_TAG = /<\s+([A-Za-z_$][\w$-]*)=(?=[{"'])|<>|<\/>|<\/[A-Za-z_$][\w$.:-]*>|<[A-Za-z_$][\w$.:-]*|\/>/g;

export function repairKeyedFragments(text) {
  if (!KEYED_FRAGMENT.test(text)) return text;

  return text
    .split("\n")
    .map((line) => (KEYED_FRAGMENT.test(line) ? repairLine(line) : line))
    .join("\n");
}

function repairLine(line) {
  const open = []; // what each unclosed tag is: "keyed", or anything else
  const edits = []; // [index, length, replacement]

  for (const m of line.matchAll(JSX_TAG)) {
    const tag = m[0];
    if (m[1] !== undefined) {
      open.push("keyed");
      edits.push([m.index, tag.indexOf(m[1]), "<Fragment "]);
    } else if (tag === "</>") {
      if (open.pop() === "keyed") edits.push([m.index, tag.length, "</Fragment>"]);
    } else if (tag.startsWith("</") || tag === "/>") {
      if (open.pop() === undefined) return line;
    } else {
      open.push("other");
    }
  }
  if (open.length > 0) return line; // the tags don't pair up: leave the line alone

  let fixed = line;
  for (const [index, length, replacement] of edits.reverse()) {
    fixed = fixed.slice(0, index) + replacement + fixed.slice(index + length);
  }
  return fixed;
}

// "<Babel message> | <the line it stopped at> [plugins: ...]"
function parseFailure({ error, plugins }, text) {
  const line = error.loc ? text.split("\n")[error.loc.line - 1] : null;
  const where = line ? ` | ${line.trim().slice(0, 160)}` : "";
  return new Error(`${error.message}${where} [plugins: ${plugins.join("+") || "none"}]`);
}

// Tokens of the statements of one scope (the module's top level, or a function body).
function tokenizeScope(statements, header, nestedFunctions) {
  const tokens = header ? [header] : [];
  for (const statement of statements) {
    tokenizeStatement(statement, tokens, nestedFunctions);
    tokens.push(STATEMENT_END);
  }
  return tokens;
}

export function canonicalUnits(ast) {
  // Tokenizing a scope finds its nested functions; they are queued at the end of `scopes`, so the loop
  // reaches them later.
  const scopes = [{ statements: unwrapModuleSyntax(ast.program.body), header: null }];
  const units = [];

  for (const scope of scopes) {
    const nestedFunctions = [];
    units.push(tokenizeScope(scope.statements, scope.header, nestedFunctions));

    for (const fn of nestedFunctions) {
      scopes.push({ statements: unwrapModuleSyntax(functionStatements(fn)), header: functionHeader(fn) });
    }
  }

  const [topLevel, ...functions] = units;
  return { topLevel, functions };
}

export function normalizeSource(text, babel) {
  const { topLevel, functions } = canonicalUnits(parseModule(text, babel));

  let tokens = topLevel.length;
  for (const fn of functions) tokens += fn.length;

  return { topLevel, functions, stats: { functions: functions.length, tokens } };
}

// `yield` is only valid as an operand when it is parenthesized, but the decompiler prints `await` results (compiled
// to generators) bare: `"a" + yield f()`, `!yield g()`. A `yield` that follows a binary or unary operator gets
// parentheses around it and its operand, which runs to the next `,` `;` or unmatched closing bracket.
const OPERATOR_BEFORE = /(?:[+\-*\/%&|^!~<>]|\?\?|(?:^|[^=!<>+\-*\/%&|^])={2,3}|[!<>]=|\b(?:typeof|void|delete|in|instanceof|new))\s*$/;

export function repairYieldOperands(text) {
  if (!text.includes("yield")) return text;
  return text.split("\n").map((line) => (line.includes("yield") ? wrapYields(line) : line)).join("\n");
}

// Which characters of a line are inside a string or template literal.
function stringMask(line) {
  const mask = new Array(line.length).fill(false);
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      mask[i] = true;
      if (ch === "\\") mask[++i] = true;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      mask[i] = true;
    }
  }
  return mask;
}

function wrapYields(line) {
  for (let guard = 0, from = 0; guard < 50; guard++) {
    const mask = stringMask(line);
    const re = /\byield\b/g;
    re.lastIndex = from;
    let found = -1;
    for (let m = re.exec(line); m; m = re.exec(line)) {
      if (!mask[m.index] && OPERATOR_BEFORE.test(line.slice(0, m.index)) && !/=>\s*$/.test(line.slice(0, m.index))) { found = m.index; break; }
    }
    if (found < 0) break;

    let depth = 0;
    let end = line.length;
    for (let i = found + 5; i < line.length; i++) {
      if (mask[i]) continue;
      const ch = line[i];
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") { if (depth === 0) { end = i; break; } depth--; }
      else if ((ch === "," || ch === ";") && depth === 0) { end = i; break; }
    }
    const operand = line.slice(found, end);
    const spaces = operand.slice(operand.trimEnd().length);
    line = `${line.slice(0, found)}(${operand.trimEnd()})${spaces}${line.slice(end)}`;
    from = found + 1;
  }
  return line;
}
