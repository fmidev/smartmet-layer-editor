import { cleanup, render } from "@testing-library/react";
import type { IssueDto } from "@tessera/server/dto";
import { afterEach, describe, expect, it } from "vitest";
import { CodeView } from "../src/components/CodeView";

afterEach(cleanup);

describe("CodeView", () => {
  it("custom line numbers", () => {
    const { container } = render(<CodeView text={"a\nb\nc"} lineNumbers={[10, 20, 30]} />);
    const nums = [...container.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].filter((e) => (e as HTMLElement).style.visibility !== "hidden").map((e) => e.textContent).filter((t) => t);
    expect(nums).toEqual(["10", "20", "30"]);
    expect(container.querySelector(".cm-content")!.textContent).toContain("a");
  });

  it("issue gutter markers", () => {
    const issue = (severity: IssueDto["severity"], message: string): IssueDto => ({ severity, code: "json-syntax", message });
    const issueLines = new Map([[2, [issue("info", "i"), issue("error", "boom")]], [3, [issue("warning", "w")]]]);
    const { container } = render(<CodeView text={"a\nb\nc"} issueLines={issueLines} />);
    const marks = [...container.querySelectorAll(".cm-issue-marker")];
    expect(marks.map((m) => m.className.replace("cm-issue-marker ", ""))).toEqual(["error", "warning"]);
    expect(marks[0].getAttribute("title")).toContain("boom");
  });

  it("reports the scroll target", () => {
    const got: number[] = [];
    const { rerender } = render(<CodeView text={"a\nb\nc"} onScrolled={(p) => got.push(p)} />);
    rerender(<CodeView text={"a\nb\nc"} scrollTo={{ line: 3 }} onScrolled={(p) => got.push(p)} />);
    expect(got).toEqual([4]);
  });
});
