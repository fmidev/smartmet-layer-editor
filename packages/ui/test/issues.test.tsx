import { cleanup, render } from "@testing-library/react";
import type { IssueDto } from "@smartmet-layer-editor/server/dto";
import { afterEach, describe, expect, it } from "vitest";
import { IssueList } from "../src/components/IssueList";

afterEach(cleanup);

describe("IssueList", () => {
  it("lists errors, then warnings, then info, otherwise in the given order", () => {
    const i = (severity: IssueDto["severity"], message: string): IssueDto => ({ severity, code: "json-syntax", message });
    render(<IssueList productFile="p.json" issues={[i("info", "i1"), i("warning", "w1"), i("error", "e1"), i("warning", "w2"), i("info", "i2"), i("error", "e2")]} />);
    expect([...document.querySelectorAll(".issue .msg")].map((e) => e.textContent)).toEqual(["e1", "e2", "w1", "w2", "i1", "i2"]);
  });
});
