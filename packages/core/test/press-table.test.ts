import { describe, expect, it } from "vitest";
import { fontSizeText, hoursFor, intListText, isBold, newCell, parseFontSize, parseIntList, symbolsOfMapping } from "../src/index.js";

describe("press table form values", () => {
  it("reads day and hour lists", () => {
    expect(parseIntList("0, 1 2", -366, 366)).toEqual({ value: [0, 1, 2] });
    expect(parseIntList("-1,0", -366, 366)).toEqual({ value: [-1, 0] });
    expect(parseIntList("", 0, 23)).toEqual({ problem: "Enter at least one number" });
    expect(parseIntList("1.5", 0, 23)).toEqual({ problem: "1.5 is not a whole number" });
    expect(parseIntList("24", 0, 23)).toEqual({ problem: "24 is not between 0 and 23" });
    expect(intListText([0, 1, 2])).toBe("0, 1, 2");
    expect(intListText(undefined)).toBe("");
  });

  it("keeps the hours as long as the days", () => {
    expect(hoursFor([0, 1, 2, 3], [6, 18])).toEqual([6, 18, 18, 18]);
    expect(hoursFor([0], [6, 18])).toEqual([6]);
    expect(hoursFor([0, 1], undefined)).toBeUndefined();
  });

  it("makes new cells from the geometry", () => {
    const g = { row_height: 20, column_width: 40 };
    expect(newCell("number", g)).toEqual({ type: "number", parameter: "Temperature", dx: 20, dy: 14.4, format: { precision: 0 } });
    expect(newCell("number", g, "WindSpeedMS").parameter).toBe("WindSpeedMS");
    expect(newCell("name", undefined)).toEqual({ type: "name", dx: 2, dy: 10.1 });
    expect(newCell("constant", g, "Lämpötila")).toMatchObject({ type: "constant", text: "Lämpötila" });
    const m = { set: "FMI/Weather", values: { "21": "21.svg", "1": "1.svg", x: "bad" }, scale: 0.15 };
    expect(symbolsOfMapping(m)).toEqual([{ value: 1, symbol: "FMI/Weather/1.svg" }, { value: 21, symbol: "FMI/Weather/21.svg" }]);
    expect(newCell("symbol", g, "", m)).toEqual({ type: "symbol", parameter: "WeatherSymbol3", dx: 20, dy: 10, symbols: symbolsOfMapping(m), scale: 0.15 });
  });

  it("reads and shows font sizes", () => {
    expect(parseFontSize("10")).toEqual({ value: "10px" });
    expect(parseFontSize("8.5 PT")).toEqual({ value: "8.5pt" });
    expect(parseFontSize("12px")).toEqual({ value: "12px" });
    expect(parseFontSize("0")).toEqual({ problem: "Must be more than 0" });
    expect(parseFontSize("1em")).toEqual({ problem: "Enter a size such as 10, 10px or 8pt" });
    expect(fontSizeText("10px")).toBe("10");
    expect(fontSizeText("8pt")).toBe("8pt");
    expect(fontSizeText(11)).toBe("11");
    expect(isBold("bold")).toBe(true);
    expect(isBold("700")).toBe(true);
    expect(isBold("normal")).toBe(false);
  });
});
