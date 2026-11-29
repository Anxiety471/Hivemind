import { describe, expect, it } from "vitest";
import { dataViewFromValue, dataViewLines, humanizeKey, limitDataView } from "./data-view";
import { compactTimestamp, splitTimestamps } from "./tool-output";

describe("humanizeKey", () => {
  it("reads camelCase and snake_case keys as sentences, keeping all-caps", () => {
    expect(humanizeKey("ticketId")).toBe("Ticket id");
    expect(humanizeKey("snake_case_key")).toBe("Snake case key");
    expect(humanizeKey("created-at")).toBe("Created at");
    expect(humanizeKey("URL")).toBe("URL");
  });
});

describe("dataViewFromValue", () => {
  it("types scalars: numbers, booleans, empty values, links and timestamps", () => {
    expect(dataViewFromValue(true)).toEqual({ type: "boolean", value: true });
    expect(dataViewFromValue(null)).toEqual({ type: "empty" });
    expect(dataViewFromValue("")).toEqual({ type: "empty" });
    expect(dataViewFromValue("https://example.com/a")).toEqual({
      type: "link",
      href: "https://example.com/a",
    });
    expect(dataViewFromValue("2026-11-29T06:05:54.499Z")).toEqual({
      type: "time",
      full: "2026-11-29T06:05:54.499Z",
    });
  });

  it("shows a value nested beyond three levels as its compact JSON", () => {
    const view = dataViewFromValue({ a: { b: { c: { d: 1 } } } });
    expect(view).toMatchObject({
      type: "group",
      entries: [
        {
          value: {
            type: "group",
            entries: [
              { value: { type: "group", entries: [{ value: { type: "raw", text: '{"d":1}' } }] } },
            ],
          },
        },
      ],
    });
  });
});

describe("limitDataView", () => {
  it("keeps whole entries up to the line budget and drops the rest", () => {
    const view = dataViewFromValue({ a: 1, b: 2, c: 3, d: 4, e: 5 });
    expect(dataViewLines(view)).toBe(5);
    const limited = limitDataView(view, 2);
    expect(limited.type === "group" ? limited.entries.map((entry) => entry.key) : []).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("timestamps", () => {
  const now = new Date(2026, 10, 29, 20, 0, 0);
  const sameDay = new Date(2026, 10, 29, 14, 5, 54).toISOString();
  const otherDay = new Date(2026, 10, 27, 14, 5, 54).toISOString();

  it("shows a timestamp from today as its time, with seconds", () => {
    expect(compactTimestamp(sameDay, now, "en-US")).toBe("14:05:54");
  });

  it("shows a timestamp from another day with the date and minutes", () => {
    expect(compactTimestamp(otherDay, now, "en-US")).toBe("Nov 27, 14:05");
  });

  it("splits text at each timestamp so the full value can be kept", () => {
    expect(splitTimestamps(`done ${sameDay} ok`, now, "en-US")).toEqual([
      "done ",
      { display: "14:05:54", full: sameDay },
      " ok",
    ]);
  });

  it("leaves a value that is not a date alone", () => {
    expect(splitTimestamps("version 2026-11-29", now, "en-US")).toEqual(["version 2026-11-29"]);
  });
});
