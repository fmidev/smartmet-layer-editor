import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const postMock = vi.fn();
vi.mock("../src/api", async (orig) => ({ ...(await orig<typeof import("../src/api")>()), post: (...a: unknown[]) => postMock(...a) }));
const { GriddingAdvisor } = await import("../src/components/GriddingAdvisor");

const F = "gridding/obs.json";
const text = JSON.stringify({ area: "europe", source: "observations", producer: "opendata", parameters: [{ name: "Temperature" }] }, null, 2);
const flush = () => act(async () => {});
beforeEach(() => { postMock.mockReset(); postMock.mockResolvedValue({ status: 200, body: { files: [{ file: F, hash: "b".repeat(64) }], undoId: "u" } }); });
afterEach(cleanup);

describe("gridding advisor", () => {
  it("shows the advice and appends the entry to the parameters", async () => {
    render(<GriddingAdvisor file={F} text={text} hash={"a".repeat(64)} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("parameter"), { target: { value: "Humidity" } });
    fireEvent.change(screen.getByLabelText("source"), { target: { value: "RH_PT1H_AVG" } });
    expect(screen.getByRole("status").textContent).toContain("Validated");
    fireEvent.click(screen.getByText("Add to parameters"));
    await flush();
    const req = postMock.mock.calls[0][1] as { edits: { file: string; json: unknown[] }[] };
    expect(req.edits[0].file).toBe(F);
    expect(req.edits[0].json).toEqual([{ op: "insert", path: ["parameters"], index: 1, value:
      { name: "Humidity", source: "RH_PT1H_AVG", prior_lapse_rate: 0, qc_threshold: 15, lolimit: 0, hilimit: 100 } }]);
  });

  it("offers nothing to add for an unsupported or existing parameter", () => {
    render(<GriddingAdvisor file={F} text={text} hash={"a".repeat(64)} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("parameter"), { target: { value: "WindDirection" } });
    expect(screen.getByRole("status").textContent).toContain("Not supported");
    expect(screen.queryByText("Add to parameters")).toBeNull();
    fireEvent.change(screen.getByLabelText("parameter"), { target: { value: "temperature" } });
    expect((screen.getByText("Add to parameters") as HTMLButtonElement).disabled).toBe(true);
  });
});
