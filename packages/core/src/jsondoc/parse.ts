import { getNodeValue, parseTree, printParseErrorCode, type Node, type ParseError, ParseErrorCode } from "jsonc-parser";
import type { Issue, JsonPath, JsonValue } from "../types.js";

export interface JsonDoc {
  text: string;
  value: JsonValue | undefined;
  tree: Node | undefined;
  issues: Issue[];
}

/** 1-based line number of a character offset. */
export function offsetToLine(text: string, offset: number): number {
  let line = 1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** First character at or after `from` that is not whitespace or a comment. */
function nextSignificant(text: string, from: number): string | undefined {
  let i = from;
  while (i < text.length) {
    const c = text[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r") i++;
    else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      i = e < 0 ? text.length : e + 2;
    } else return c;
  }
  return undefined;
}

/**
 * Parse JSON the way jsoncpp does: comments and tabs are accepted, trailing commas
 * are tolerated (reported as warnings), duplicate keys resolve to the last value.
 */
export function parseJsonDoc(text: string, file?: string): JsonDoc {
  const issues: Issue[] = [];
  const withFile = (i: Issue): Issue => (file === undefined ? i : { ...i, file });

  // jsoncpp skips a leading BOM; a space of the same length keeps every offset valid.
  const src = text.startsWith("\uFEFF") ? " " + text.slice(1) : text;
  const errors: ParseError[] = [];
  const tree = parseTree(src, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length > 0) {
    for (const e of errors) {
      issues.push(
        withFile({
          severity: "error",
          code: "json-syntax",
          message: `JSON syntax error at line ${offsetToLine(text, e.offset)}: ${printParseErrorCode(e.error)}`,
          line: offsetToLine(text, e.offset),
          offset: e.offset,
        }),
      );
    }
    return { text, value: undefined, tree, issues };
  }

  const strict: ParseError[] = [];
  parseTree(src, strict, { allowTrailingComma: false, disallowComments: false });
  // One document-level warning, pointing at the first trailing comma.
  for (const e of strict) {
    if (e.error !== ParseErrorCode.ValueExpected && e.error !== ParseErrorCode.PropertyNameExpected) continue;
    const next = nextSignificant(text, e.offset);
    if (next !== "]" && next !== "}") continue;
    issues.push(
      withFile({
        severity: "warning",
        code: "trailing-comma",
        message: `trailing comma at line ${offsetToLine(text, e.offset)} (accepted by the server's JSON reader)`,
        line: offsetToLine(text, e.offset),
        offset: e.offset,
      }),
    );
    break;
  }

  const value = tree ? (getNodeValue(tree) as JsonValue) : undefined;
  return { text, value, tree, issues };
}

/**
 * The span of the value at `path` in the document's text, with its 1-based line; undefined when
 * the path does not exist (or the document did not parse into a tree). A duplicated key resolves
 * to its last occurrence, as parsing does. Numbers address array elements, strings object members.
 */
export function locatePath(doc: JsonDoc, path: JsonPath): { offset: number; length: number; line: number } | undefined {
  let node = doc.tree;
  for (const seg of path) {
    if (node === undefined) return undefined;
    if (typeof seg === "number") {
      node = node.type === "array" ? node.children?.[seg] : undefined;
    } else if (node.type === "object") {
      let found: Node | undefined;
      for (const prop of node.children ?? []) if (prop.children?.[0]?.value === seg) found = prop.children[1];
      node = found;
    } else return undefined;
  }
  if (node === undefined) return undefined;
  return { offset: node.offset, length: node.length, line: offsetToLine(doc.text, node.offset) };
}
