import postcss, { type Declaration, type Root, type Rule } from "postcss";
import type { Issue } from "../types.js";
import type { EditResult } from "../jsondoc/edit.js";

export interface CssRuleInfo {
  selector: string;
  className?: string;
  decls: Record<string, string>;
  /** 1-based line and string offset of the rule's start */
  line: number;
  offset: number;
}
export interface CssDoc { text: string; rules: CssRuleInfo[]; issues: Issue[] }

export type CssEdit =
  | { op: "setDecl"; className: string; prop: string; value: string }
  | { op: "removeDecl"; className: string; prop: string }
  | { op: "addRule"; className: string; decls: Record<string, string> }
  | { op: "removeRule"; className: string };

// CSS identifiers: ASCII letters, digits, "_", "-" and any non-ASCII code point (escapes not supported).
const CLASS_SELECTOR = /^\.(-?[A-Za-z_\u0080-\u{10FFFF}][\w\u0080-\u{10FFFF}-]*)$/u;
const CLASS_NAME = /^-?[A-Za-z_\u0080-\u{10FFFF}][\w\u0080-\u{10FFFF}-]*$/u;
/** True for a class name addRule / setDecl accept (no escapes). */
export const isCssClassName = (s: string): boolean => CLASS_NAME.test(s);
const PROP_NAME = /^-?[A-Za-z_][\w-]*$/;

/** parse never reads files or source maps. */
function parse(text: string): Root {
  return postcss.parse(text, { from: undefined, map: false });
}

/** A top-level rule whose selector is exactly one class selector. */
function classOf(node: { type: string; parent?: unknown; selector?: string }): string | undefined {
  if (node.type !== "rule" || node.parent === undefined || (node.parent as { type: string }).type !== "root") return undefined;
  return CLASS_SELECTOR.exec(node.selector ?? "")?.[1];
}

function ruleInfos(root: Root): CssRuleInfo[] {
  const out: CssRuleInfo[] = [];
  root.walkRules((rule) => {
    const decls: Record<string, string> = {};
    rule.each((n) => {
      if (n.type === "decl") decls[n.prop] = n.value;
    });
    out.push({ selector: rule.selector, className: classOf(rule), decls, line: rule.source?.start?.line ?? 0, offset: rule.source?.start?.offset ?? 0 });
  });
  return out;
}

export function parseCssDoc(text: string, file?: string): CssDoc {
  try {
    return { text, rules: ruleInfos(parse(text)), issues: [] };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const issue: Issue = { severity: "error", code: "css-syntax", message, ...(file !== undefined ? { file } : {}) };
    // postcss's CssSyntaxError carries a 1-based line and column.
    const { line, column } = e as { line?: unknown; column?: unknown };
    if (typeof line === "number" && typeof column === "number") {
      issue.line = line;
      issue.offset = lineColumnOffset(text, line, column);
    }
    return { text, rules: [], issues: [issue] };
  }
}

/** String offset of a 1-based line and column. */
function lineColumnOffset(text: string, line: number, column: number): number {
  let offset = 0;
  for (let l = 1; l < line; l++) {
    const nl = text.indexOf("\n", offset);
    if (nl < 0) return text.length;
    offset = nl + 1;
  }
  return Math.min(offset + column - 1, text.length);
}

class Refusal extends Error {}
const refuse = (reason: string): never => {
  throw new Refusal(reason);
};

function validValue(v: string): boolean {
  return v.trim() === v && v !== "" && !/[;{}!\n\r]/.test(v) && !v.includes("/*") && !v.includes("*/") && balanced(v);
}
function balanced(v: string): boolean {
  let depth = 0;
  let quote = "";
  for (const ch of v) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")" && --depth < 0) return false;
  }
  return depth === 0 && quote === "";
}

function findRules(root: Root, className: string): Rule[] {
  const found: Rule[] = [];
  root.each((n) => {
    if (n.type === "rule" && classOf(n) === className) found.push(n);
  });
  return found;
}

function findUnique(root: Root, className: string): Rule {
  if (!CLASS_NAME.test(className)) refuse("invalid class name");
  const rules = findRules(root, className);
  if (rules.length === 0) refuse("rule not found");
  if (rules.length > 1) refuse("ambiguous rule");
  return rules[0];
}

function declsNamed(rule: Rule, prop: string): Declaration[] {
  const out: Declaration[] = [];
  rule.each((n) => {
    if (n.type === "decl" && n.prop.toLowerCase() === prop.toLowerCase()) out.push(n);
  });
  return out;
}

function lastDecl(rule: Rule): Declaration | undefined {
  let last: Declaration | undefined;
  rule.each((n) => {
    if (n.type === "decl") last = n;
  });
  return last;
}

/** Everything except the rules for className, as comparable data. */
function others(text: string, className: string): string {
  const root = parse(text);
  const infos = ruleInfos(root).filter((r) => r.className !== className).map(({ line: _l, offset: _o, ...r }) => r);
  return JSON.stringify(infos);
}

function eolOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function applyOne(text: string, edit: CssEdit): string {
  const root = parse(text);
  const className = edit.className;
  switch (edit.op) {
    case "setDecl": {
      if (!PROP_NAME.test(edit.prop)) refuse("invalid property name");
      if (!validValue(edit.value)) refuse("invalid value");
      const rule = findUnique(root, className);
      const existing = declsNamed(rule, edit.prop);
      if (existing.length > 1) refuse("ambiguous declaration");
      if (existing.length === 1) {
        if (existing[0].value !== edit.value && existing[0].raws.value) refuse("comment inside value");
        existing[0].value = edit.value;
      } else {
        const last = lastDecl(rule);
        if (last) {
          rule.append({ prop: edit.prop, value: edit.value, raws: { before: last.raws.before, between: last.raws.between } });
        } else {
          rule.append({ prop: edit.prop, value: edit.value, raws: { before: " ", between: ": " } });
          rule.raws.semicolon = true;
          if (!rule.raws.after) rule.raws.after = " ";
        }
      }
      break;
    }
    case "removeDecl": {
      if (!PROP_NAME.test(edit.prop)) refuse("invalid property name");
      const rule = findUnique(root, className);
      const existing = declsNamed(rule, edit.prop);
      if (existing.length > 1) refuse("ambiguous declaration");
      existing[0]?.remove();
      break;
    }
    case "removeRule":
      findUnique(root, className).remove();
      break;
    case "addRule": {
      if (!CLASS_NAME.test(className)) refuse("invalid class name");
      if (findRules(root, className).length > 0) refuse("rule exists");
      const parts: string[] = [];
      const seen = new Set<string>();
      for (const [p, v] of Object.entries(edit.decls)) {
        if (!PROP_NAME.test(p)) refuse("invalid property name");
        if (!validValue(v)) refuse("invalid value");
        if (seen.has(p.toLowerCase())) refuse("ambiguous declaration");
        seen.add(p.toLowerCase());
        parts.push(`${p}: ${v};`);
      }
      const eol = eolOf(text);
      const sep = text === "" || text.endsWith("\n") ? "" : eol;
      return `${text}${sep}.${className} {${parts.length ? " " + parts.join(" ") : ""} }${eol}`;
    }
  }
  return root.toString();
}

function verify(before: string, after: string, edit: CssEdit): void {
  let root: Root;
  try {
    root = parse(after);
  } catch {
    return refuse("edit produced invalid CSS");
  }
  if (others(before, edit.className) !== others(after, edit.className)) refuse("edit disturbed other rules");
  const rules = findRules(root, edit.className);
  switch (edit.op) {
    case "setDecl": {
      const prev = findRules(parse(before), edit.className)[0];
      const wasImportant = prev ? (declsNamed(prev, edit.prop)[0]?.important ?? false) : false;
      const d = rules.length === 1 ? declsNamed(rules[0], edit.prop) : [];
      if (d.length !== 1 || d[0].value !== edit.value || Boolean(d[0].important) !== wasImportant) refuse("edit verification failed");
      break;
    }
    case "removeDecl":
      if (rules.length !== 1 || declsNamed(rules[0], edit.prop).length !== 0) refuse("edit verification failed");
      break;
    case "removeRule":
      if (rules.length !== 0) refuse("edit verification failed");
      break;
    case "addRule": {
      if (rules.length !== 1) return refuse("edit verification failed");
      const got = ruleInfos(root).find((r) => r.className === edit.className)!.decls;
      if (JSON.stringify(got) !== JSON.stringify(edit.decls)) refuse("edit verification failed");
      break;
    }
  }
}

export function applyCssEdits(text: string, edits: CssEdit[]): EditResult {
  try {
    parse(text);
    let cur = text;
    for (const edit of edits) {
      let next: string;
      try {
        next = applyOne(cur, edit);
      } catch (e) {
        if (e instanceof Refusal) throw e;
        throw new Refusal("edit failed");
      }
      verify(cur, next, edit);
      cur = next;
    }
    return { ok: true, text: cur, changed: cur !== text };
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, reason: e.message };
    if (e instanceof Error && e.name === "CssSyntaxError") return { ok: false, reason: "syntax error in file" };
    return { ok: false, reason: "edit failed" };
  }
}
