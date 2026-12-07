/**
 * The TypeScript side of internal/cron's differential test: what croner 10.0.1 answers, case by
 * case, as NDJSON, one `[expression, zone, fromISO, nextISO | null | "error"]` per line.
 *   tsx apps/api-go/tools/cron-croner-diff.mts core <year>   croner's own nextRun on the wall clock
 *   tsx apps/api-go/tools/cron-croner-diff.mts zones         nextCronDate (packages/core) in zones
 *   tsx apps/api-go/tools/cron-croner-diff.mts random <seed> <count>  generated, malformed included
 *
 * `core` is Cron#nextRun with utcOffset 0, which is the clock nextCronDate gives croner; its input
 * is the wall time as a UTC instant, so zones play no part and every day of the year is a start.
 * It is the part that finds a divergence in croner's day-overflow handling (a February start).
 */
import { createRequire } from "node:module";
import { nextCronDate } from "../../../packages/core/src/routines/schedule.js";

// croner is packages/core's dependency, so it is resolved from there, as schedule.ts does.
const { Cron } = createRequire(new URL("../../../packages/core/package.json", import.meta.url))(
  "croner",
) as typeof import("croner");
process.emitWarning = () => {};
const mode = process.argv[2];

const DAYS = [
  "*", "1", "2", "15", "28", "29", "30", "31", "1,15", "1,31", "*/2", "*/3", "*/4", "*/5", "*/6",
  "*/7", "*/10", "*/15", "*/16", "*/31", "1-5", "10-20", "25-31", "29-31", "2-30/4", "1-31/2",
  "L", "LW", "1W", "15W", "28W", "29W", "30W", "31W", "5,L", "L,1",
];
const DOWS = [
  "*", "1", "0", "5", "6", "7", "1-5", "MON", "SUN", "SAT", "1#1", "3#3", "5#5", "1#2", "0#1", "5L",
  "1L", "+1", "+1-5", "1,3", "FRI#2,MON",
];
const MONTHS = ["*", "2", "3", "2,3", "1-3", "*/2", "FEB-MAR", "12", "1", "4", "6,9,11", "*/3"];
const TIMES = ["0 0", "30 2", "59 23", "*/15 */6", "0 */5", "0 12", "15 3", "*/7 0"];

function expressions(): string[] {
  const out: string[] = [];
  for (const d of DAYS) for (const w of DOWS) out.push(`0 0 ${d} * ${w}`);
  for (const m of MONTHS)
    for (const d of ["1", "*/5", "1,15", "31", "L", "29", "*"])
      for (const w of ["*", "1", "1#1"]) out.push(`0 0 ${d} ${m} ${w}`);
  for (const t of TIMES) for (const d of ["*/5", "1", "31", "L", "*", "29-31"]) out.push(`${t} ${d} * *`);
  return [...new Set(out)];
}

const line = (expression: string, zone: string, from: Date, next: string | null) =>
  console.log(JSON.stringify([expression, zone, from.toISOString(), next]));

if (mode === "core") {
  const year = Number(process.argv[3]);
  for (const expression of expressions()) {
    const cron = new Cron(expression, { paused: true, utcOffset: 0 });
    for (let day = 0; day < 366; day += 1) {
      const from = new Date(Date.UTC(year, 0, 1 + day, 0, 0, 37));
      if (from.getUTCFullYear() !== year) break;
      for (const shift of year === 2028 ? [0, 12 * 3600e3 + 34 * 60e3 + 19e3] : [0]) {
        const at = new Date(from.getTime() + shift);
        line(expression, "UTC", at, cron.nextRun(at)?.toISOString() ?? null);
      }
    }
  }
} else if (mode === "zones") {
  const zones = [
    "UTC", "America/New_York", "Europe/London", "Australia/Lord_Howe", "Asia/Kolkata", "Pacific/Apia",
    "America/Sao_Paulo", "Africa/Casablanca", "Pacific/Chatham", "America/St_Johns", "Asia/Tehran",
    "Antarctica/Troll",
  ];
  const exprs = expressions().filter((_, index) => index % 50 === 0);
  const extra = ["0 0 */5 * *", "0 0 1 * 1", "30 4 1-7 * 1", "0 0 31 * 1#1", "0 0 1-3 * MON", "30 2 * * *", "30 1 * * *", "0 2 8 3 *"];
  const froms: Date[] = [];
  for (let month = 0; month < 36; month += 1)
    for (const day of [26, 31]) {
      const date = new Date(Date.UTC(2026, month, day, 6, 30, 37));
      if (date.getUTCMonth() === month % 12) froms.push(date);
    }
  // The clock changes of 2026 in the zones above, minutes either side.
  for (const iso of ["2026-03-08T06:30:00Z", "2026-03-08T07:30:00Z", "2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z", "2026-03-29T00:30:00Z", "2026-03-29T01:30:00Z", "2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z", "2026-04-04T14:45:00Z", "2026-10-03T15:45:00Z", "2026-09-26T13:30:00Z", "2026-03-27T22:00:00Z", "2028-02-28T12:00:00Z", "2026-02-28T23:59:30Z"])
    froms.push(new Date(iso));
  for (const zone of zones)
    for (const expression of [...exprs, ...extra])
      for (const from of froms) {
        let next: string | null;
        try {
          next = nextCronDate(expression, from, zone).toISOString();
        } catch {
          next = "error";
        }
        line(expression, zone, from, next);
      }
} else if (mode === "random") {
  let state = Number(process.argv[3] ?? 3) >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const tokens = ["*", "*/5", "*/0", "*/1", "*/7", "0", "1", "5", "7", "12", "15", "23", "24", "28", "29", "30", "31", "32", "59", "60", "-1", "1-5", "5-1", "0-7", "10-20/3", "1/2", "0/15", "1,2,3", "1,,2", "1-3,7-9", "L", "5L", "L-1", "LW", "15W", "W", "?", "1#2", "5#5", "5#6", "MON", "Mon-Fri", "SUN", "sat", "JAN", "dec", "jan-mar", "feb", "MON,WED", "*/2,5", "1-5/2,10", "H", "1.5", "a"];
  const valid = [
    ["0", "5", "15", "30", "59", "*/5", "*/15", "1-5", "0,30", "10-20/3"],
    ["0", "2", "9", "12", "23", "*/6", "*/5", "1-5", "9-17", "0,12"],
    ["1", "2", "15", "28", "29", "30", "31", "*/2", "*/5", "*/7", "1-7", "1,15", "L", "LW", "15W", "31W", "29-31", "2-30/4"],
    ["1", "2", "3", "12", "2,3", "*/2", "1-3", "FEB", "jan-mar", "6,9,11"],
    ["0", "1", "5", "7", "1-5", "MON", "Mon-Fri", "SUN", "1#1", "5#2", "3L", "+1", "1,3"],
  ] as const;
  const zones = ["UTC", "America/New_York", "Europe/London", "Australia/Lord_Howe", "Asia/Kolkata", "Pacific/Apia", "America/Sao_Paulo", "Africa/Casablanca", "Europe/Dublin", "Asia/Tehran", "America/St_Johns", "Pacific/Chatham", "Antarctica/Troll", "Asia/Gaza", "America/Havana"];
  const count = Number(process.argv[4] ?? 20000);
  for (let index = 0; index < count; index += 1) {
    // Mostly tokens every field accepts, so most cases have an answer; the rest is malformed on purpose.
    const fields = Array.from({ length: 5 }, (_, position) =>
      random() < 0.4 ? "*" : random() < 0.85 ? pick(valid[position] as readonly string[]) : pick(tokens),
    );
    const expression = fields.join(random() < 0.9 ? " " : "  ");
    const from = new Date(Date.UTC(2026, 0, 1) + Math.floor(random() * 4 * 365 * 86400) * 1000 + Math.floor(random() * 1000));
    const zone = pick(zones);
    let next: string | null;
    try {
      next = nextCronDate(expression, from, zone).toISOString();
    } catch {
      next = "error";
    }
    line(expression, zone, from, next);
  }
} else {
  throw new Error(`unknown mode ${mode}`);
}
