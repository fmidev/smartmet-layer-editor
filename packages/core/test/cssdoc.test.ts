import { describe, expect, it } from "vitest";
import postcss from "postcss";
import { applyCssEdits, parseCssDoc } from "../src/cssdoc/cssdoc.js";

function ok(r: ReturnType<typeof applyCssEdits>) {
  if (!r.ok) throw new Error(r.reason);
  return r;
}
function refused(r: ReturnType<typeof applyCssEdits>) {
  if (r.ok) throw new Error("expected refusal, got: " + r.text);
  return r.reason;
}

describe("round trip", () => {
  const samples = [
    ".iceconcentration_10_inf\t\t{ stroke: none; fill: #bfbdbe }\n",
    ".seatemp_inf_1    {stroke: none; fill: #c7e5ed;}\n",
    "/* header */\n.Cloudiness_1\t{ stroke:none; fill: rgb(238,238,238) }\n",
  ];
  for (const t of samples) {
    it(`byte identical: ${JSON.stringify(t.slice(0, 30))}`, () => {
      expect(postcss.parse(t).toString()).toBe(t);
      const r = ok(applyCssEdits(t, []));
      expect(r.changed).toBe(false);
      expect(r.text).toBe(t);
    });
  }
});

describe("parseCssDoc", () => {
  it("class names may contain non-ASCII characters (CSS identifiers allow them; WildFire.css uses ×)", () => {
    const d = parseCssDoc(".WildFire_1×10−8 { fill: red; }\n.ä { fill: blue; }\n");
    expect(d.rules.map((r) => r.className)).toEqual(["WildFire_1×10−8", "ä"]);
    const r = ok(applyCssEdits(".WildFire_1×10−8 { fill: red; }\n", [{ op: "setDecl", className: "WildFire_1×10−8", prop: "fill", value: "blue" }]));
    expect(r.text).toBe(".WildFire_1×10−8 { fill: blue; }\n");
  });

  it("reports rules, className and decls", () => {
    const d = parseCssDoc("/* c */\n.a { fill: red; stroke: none !important }\n.b, .c { fill: blue }\nsvg { }\n");
    expect(d.issues).toEqual([]);
    expect(d.rules.map((r) => r.className)).toEqual(["a", undefined, undefined]);
    expect(d.rules[0]).toMatchObject({ selector: ".a", line: 2, decls: { fill: "red", stroke: "none" } });
    expect(d.rules[1].selector).toBe(".b, .c");
  });
  it("syntax error becomes an issue", () => {
    const d = parseCssDoc(".a { fill: red", "x.css");
    expect(d.issues[0]).toMatchObject({ severity: "error", file: "x.css" });
  });
});

describe("setDecl", () => {
  it("changes only the value", () => {
    const r = ok(applyCssEdits(".a\t{ stroke:none; fill: rgb(1,2,3) }\n", [{ op: "setDecl", className: "a", prop: "fill", value: "#ff0000" }]));
    expect(r.text).toBe(".a\t{ stroke:none; fill: #ff0000 }\n");
    expect(r.changed).toBe(true);
  });
  it("same value is no change", () => {
    const t = ".a { fill: red }\n";
    expect(ok(applyCssEdits(t, [{ op: "setDecl", className: "a", prop: "fill", value: "red" }])).changed).toBe(false);
  });
  it("adds missing prop keeping style", () => {
    const r = ok(applyCssEdits(".a {stroke: none; fill: red;}", [{ op: "setDecl", className: "a", prop: "stroke-width", value: "2" }]));
    expect(r.text).toBe(".a {stroke: none; fill: red; stroke-width: 2;}");
  });
  it("adds to last declaration without semicolon", () => {
    const r = ok(applyCssEdits(".a { fill: red }\n", [{ op: "setDecl", className: "a", prop: "stroke", value: "none" }]));
    expect(r.text).toBe(".a { fill: red; stroke: none }\n");
  });
  it("adds to multi-line rule with CRLF", () => {
    const t = ".a {\r\n  fill: red;\r\n}\r\n.b { fill: blue }\r\n";
    const r = ok(applyCssEdits(t, [{ op: "setDecl", className: "a", prop: "stroke", value: "none" }]));
    expect(r.text).toBe(".a {\r\n  fill: red;\r\n  stroke: none;\r\n}\r\n.b { fill: blue }\r\n");
  });
  it("adds to empty rule", () => {
    const r = ok(applyCssEdits(".a {}\n.b { }\n", [{ op: "setDecl", className: "a", prop: "fill", value: "red" }]));
    expect(r.text).toBe(".a { fill: red; }\n.b { }\n");
  });
  it("keeps !important and comments", () => {
    const t = ".a { /* x */ fill: red !important; /* y */ stroke: none }\n";
    const r = ok(applyCssEdits(t, [{ op: "setDecl", className: "a", prop: "fill", value: "blue" }]));
    expect(r.text).toBe(".a { /* x */ fill: blue !important; /* y */ stroke: none }\n");
  });
  it("compound selector is not a single-class rule", () => {
    const t = ".a, .b { fill: red }\n";
    expect(refused(applyCssEdits(t, [{ op: "setDecl", className: "a", prop: "fill", value: "blue" }]))).toBe("rule not found");
  });
  it("rule in @media is not touched", () => {
    const t = "@media print { .a { fill: red } }\n.a { fill: blue }\n";
    const r = ok(applyCssEdits(t, [{ op: "setDecl", className: "a", prop: "fill", value: "green" }]));
    expect(r.text).toBe("@media print { .a { fill: red } }\n.a { fill: green }\n");
  });
  it("ambiguous rule refused", () => {
    expect(refused(applyCssEdits(".a { fill: red }\n.a { fill: blue }\n", [{ op: "setDecl", className: "a", prop: "fill", value: "x" }]))).toBe("ambiguous rule");
  });
  it("rule not found refused", () => {
    expect(refused(applyCssEdits(".a { fill: red }\n", [{ op: "setDecl", className: "z", prop: "fill", value: "x" }]))).toBe("rule not found");
  });
  it("hostile values refused, never corrupting", () => {
    for (const value of ["red; } .evil { x: y", "a}", "{", "", "a\nb"]) {
      expect(refused(applyCssEdits(".a { fill: red }\n", [{ op: "setDecl", className: "a", prop: "fill", value }]))).toMatch(/invalid/);
    }
    expect(refused(applyCssEdits(".a { fill: red }\n", [{ op: "setDecl", className: "a", prop: "fi:ll", value: "x" }]))).toMatch(/invalid/);
  });
  it("syntax error refused, no throw", () => {
    expect(refused(applyCssEdits(".a { fill: red", [{ op: "setDecl", className: "a", prop: "fill", value: "x" }]))).toBe("syntax error in file");
    expect(refused(applyCssEdits(".a { fill: red", []))).toBe("syntax error in file");
  });
});

describe("other edits", () => {
  it("removeDecl", () => {
    const r = ok(applyCssEdits(".a { stroke: none; fill: red; }\n", [{ op: "removeDecl", className: "a", prop: "fill" }]));
    expect(r.text).toBe(".a { stroke: none; }\n");
  });
  it("removeDecl of absent prop is no change", () => {
    expect(ok(applyCssEdits(".a { fill: red; }\n", [{ op: "removeDecl", className: "a", prop: "x" }])).changed).toBe(false);
  });
  it("removeRule keeps neighbours", () => {
    const t = "/* h */\n.a { fill: red }\nsvg { }\n.b { fill: blue }\n";
    const r = ok(applyCssEdits(t, [{ op: "removeRule", className: "a" }]));
    expect(r.text).toBe("/* h */\nsvg { }\n.b { fill: blue }\n");
  });
  it("removeRule not found / ambiguous", () => {
    expect(refused(applyCssEdits(".a {}\n", [{ op: "removeRule", className: "q" }]))).toBe("rule not found");
    expect(refused(applyCssEdits(".a {}\n.a {}\n", [{ op: "removeRule", className: "a" }]))).toBe("ambiguous rule");
  });
  it("addRule appends in standard format", () => {
    const r = ok(applyCssEdits(".a { fill: red }\n", [{ op: "addRule", className: "b", decls: { stroke: "none", fill: "#fff" } }]));
    expect(r.text).toBe(".a { fill: red }\n.b { stroke: none; fill: #fff; }\n");
  });
  it("addRule uses file EOL and adds missing final newline", () => {
    const r = ok(applyCssEdits(".a { fill: red }", [{ op: "addRule", className: "b", decls: { fill: "#fff" } }]));
    expect(r.text).toBe(".a { fill: red }\n.b { fill: #fff; }\n");
    const c = ok(applyCssEdits(".a { fill: red }\r\n", [{ op: "addRule", className: "b", decls: { fill: "#fff" } }]));
    expect(c.text).toBe(".a { fill: red }\r\n.b { fill: #fff; }\r\n");
  });
  it("addRule to empty file; existing class refused", () => {
    expect(ok(applyCssEdits("", [{ op: "addRule", className: "b", decls: { fill: "red" } }])).text).toBe(".b { fill: red; }\n");
    expect(refused(applyCssEdits(".b {}\n", [{ op: "addRule", className: "b", decls: {} }]))).toBe("rule exists");
  });
  it("addRule hostile input refused", () => {
    expect(refused(applyCssEdits("", [{ op: "addRule", className: "b c", decls: {} }]))).toMatch(/invalid/);
    expect(refused(applyCssEdits("", [{ op: "addRule", className: "b", decls: { fill: "x; }" } }]))).toMatch(/invalid/);
  });
  it("non-class rules, comments and @media survive any edit", () => {
    const t = "/* top */\nsvg { }\n@media print {\n  .a { fill: red }\n}\n.a { fill: blue } /* tail */\n";
    const r = ok(applyCssEdits(t, [{ op: "setDecl", className: "a", prop: "fill", value: "green" }, { op: "addRule", className: "n", decls: { fill: "red" } }]));
    expect(r.text).toBe("/* top */\nsvg { }\n@media print {\n  .a { fill: red }\n}\n.a { fill: green } /* tail */\n.n { fill: red; }\n");
  });

  it("setDecl on an important declaration keeps !important exactly once", () => {
    for (const t of [".a { fill: red !important }\n", ".a { fill: red!important }\n", ".a { fill: red ! important }\n"]) {
      const r = ok(applyCssEdits(t, [{ op: "setDecl", className: "a", prop: "fill", value: "blue" }]));
      expect(r.text.match(/important/g)).toHaveLength(1);
      expect(r.text).toMatch(/fill: blue ?! ?important/);
    }
  });
  it("value containing ! is refused", () => {
    for (const t of [".a { fill: red !important }\n", ".a { fill: red }\n"]) {
      expect(refused(applyCssEdits(t, [{ op: "setDecl", className: "a", prop: "fill", value: "blue !important" }]))).toBe("invalid value");
    }
    expect(refused(applyCssEdits("", [{ op: "addRule", className: "a", decls: { fill: "blue !important" } }]))).toBe("invalid value");
  });
  it("comment inside value refused, same value fine", () => {
    const t = ".a { fill: red/* c */; }\n";
    expect(refused(applyCssEdits(t, [{ op: "setDecl", className: "a", prop: "fill", value: "blue" }]))).toBe("comment inside value");
    expect(ok(applyCssEdits(t, [{ op: "setDecl", className: "a", prop: "fill", value: "red" }])).changed).toBe(false);
  });
  it("case-variant duplicate props refused", () => {
    expect(refused(applyCssEdits("", [{ op: "addRule", className: "a", decls: { fill: "red", FILL: "blue" } }]))).toBe("ambiguous declaration");
  });
  it("setDecl with duplicate declarations is ambiguous", () => {
    expect(refused(applyCssEdits(".a { fill: red; fill: blue }\n", [{ op: "setDecl", className: "a", prop: "fill", value: "x" }]))).toBe("ambiguous declaration");
  });
  it("; inside url() or string is refused as invalid value", () => {
    for (const value of ["url(data:image/png;base64,AA)", '"a;b"']) {
      expect(refused(applyCssEdits(".a { fill: red }\n", [{ op: "setDecl", className: "a", prop: "fill", value }]))).toBe("invalid value");
    }
  });
});
