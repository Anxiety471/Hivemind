import {
  chmodSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CLIENT_BUILD_HEADER,
  CLIENT_UPDATE_REQUIRED,
  SERVER_BUILD_HEADER,
} from "@rakazo/contracts";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  clientBuildMiddleware,
  createWebBuildReader,
  WEB_BUILD_POLL_MS,
  WEB_BUILD_SETTLE_MS,
} from "./client-build.js";

function app(webBuild: string | undefined, minimums = {}) {
  const hono = new Hono();
  hono.use("/rpc/*", clientBuildMiddleware({ webBuild: () => webBuild, minimums }));
  hono.post("/rpc/me", (c) => c.json({ json: { ok: true } }));
  return hono;
}
const call = (hono: Hono, build?: string) =>
  hono.request("/rpc/me", {
    method: "POST",
    headers: build ? { [CLIENT_BUILD_HEADER]: build } : {},
  });

describe("client build handshake", () => {
  it("names the deployed web build on every reply", async () => {
    const response = await call(app("20261022093015"), "web/20261001000000");
    expect(response.status).toBe(200);
    expect(response.headers.get(SERVER_BUILD_HEADER)).toBe("20261022093015");
  });

  it("stays quiet without a known web build", async () => {
    const response = await call(app(undefined));
    expect(response.headers.get(SERVER_BUILD_HEADER)).toBeNull();
  });

  it("refuses a build older than its kind's minimum with a 426 RPC error", async () => {
    const hono = app("20261022093015", { web: "20261022000000" });
    const refused = await call(hono, "web/20261021235959");
    expect(refused.status).toBe(426);
    expect(refused.headers.get(SERVER_BUILD_HEADER)).toBe("20261022093015");
    expect(await refused.json()).toEqual({
      json: {
        defined: false,
        code: CLIENT_UPDATE_REQUIRED,
        status: 426,
        message: "Update required",
      },
    });
    expect((await call(hono, "web/20261022000000")).status).toBe(200);
    expect((await call(hono, "mobile/20200101000000")).status).toBe(200);
    expect((await call(hono)).status).toBe(200);
  });
  it("names the build the reader holds when each request arrives, also on the 426", async () => {
    let build: string | undefined = "20261022093015";
    const hono = new Hono();
    hono.use(
      "/rpc/*",
      clientBuildMiddleware({ webBuild: () => build, minimums: { web: "20261022000000" } }),
    );
    hono.post("/rpc/me", (c) => c.json({ json: { ok: true } }));
    const serve = async (client?: string) =>
      (await call(hono, client)).headers.get(SERVER_BUILD_HEADER);
    expect(await serve()).toBe("20261022093015");
    build = "20261205101112";
    expect(await serve()).toBe("20261205101112");
    expect(await serve("web/20200101000000")).toBe("20261205101112");
    build = undefined;
    expect(await serve()).toBeNull();
    expect(await serve("web/20200101000000")).toBeNull();
  });
});

const OLD = "20261203190456";
const NEW = "20261205101112";
const T0 = Date.UTC(2026, 11, 5, 12, 0, 0);

/** A build-id file in a temp dir, a clock to move, and a reader on them. */
function follow(initial: string | null, age = 3_600_000) {
  const dir = mkdtempSync(path.join(tmpdir(), "rk-build-"));
  const file = path.join(dir, "build-id");
  // `at` is the wall clock; `skew` is how far it has been stepped, so `at - skew` is monotonic.
  const clock = { at: T0, skew: 0 };
  const write = (body: string, ageMs: number, target = file) => {
    writeFileSync(target, body);
    const stamp = new Date(clock.at - ageMs);
    utimesSync(target, stamp, stamp);
  };
  if (initial !== null) write(initial, age);
  const reader = (extra: Parameters<typeof createWebBuildReader>[1] = {}) =>
    createWebBuildReader(pathToFileURL(file), {
      now: () => clock.at,
      monotonic: () => clock.at - clock.skew,
      mtimeOnly: true,
      ...extra,
    });
  /** Moves past the poll interval and reads. */
  const poll = (read: () => string | undefined) => {
    clock.at += WEB_BUILD_POLL_MS;
    return read();
  };
  /** A reader built the way `app.ts` builds one: no `mtimeOnly` (only the clocks are injected). */
  const production = (extra: Parameters<typeof createWebBuildReader>[1] = {}) =>
    createWebBuildReader(pathToFileURL(file), {
      monotonic: () => clock.at - clock.skew,
      ...extra,
    });
  return { dir, file, clock, write, reader, production, poll };
}

describe("the web build id follows its file", () => {
  it("adopts the file at start whatever its age, and stays quiet without one", () => {
    const fresh = follow(`${OLD}\n`, 1_000); // written a second ago: a deploy builds, then restarts
    expect(fresh.reader()()).toBe(OLD);
    expect(follow(null).reader()()).toBeUndefined();
    expect(follow("not-a-build").reader()()).toBeUndefined();
    expect(follow("").reader()()).toBeUndefined();
  });

  it("adopts a new id only once the file has settled", () => {
    const f = follow(`${OLD}\n`);
    const read = f.reader();
    f.write(`${NEW}\n`, 1_000); // the build is still writing its assets
    expect(f.poll(read)).toBe(OLD);
    // The file is now 2s old. Move to where the next poll finds it 1ms short of the settle time.
    f.clock.at += WEB_BUILD_SETTLE_MS - 2_000 - WEB_BUILD_POLL_MS - 1;
    expect(f.poll(read)).toBe(OLD);
    expect(f.poll(read)).toBe(NEW); // a second later it is past it
    expect(f.poll(read)).toBe(NEW);
  });

  it("looks at the file at most once per poll interval", () => {
    const f = follow(`${OLD}\n`);
    const read = f.reader();
    f.write(`${NEW}\n`, 7_200_000);
    expect(read()).toBe(OLD);
    f.clock.at += WEB_BUILD_POLL_MS - 1;
    expect(read()).toBe(OLD);
    f.clock.at += 1;
    expect(read()).toBe(NEW);
  });

  it("keeps the last good id across an empty, torn, malformed or missing file, then recovers", () => {
    const f = follow(`${OLD}\n`);
    const read = f.reader();
    const bodies = ["", "\n", "2026120", "20261205101", "not-a-build", `${NEW}garbage`];
    bodies.forEach((body, i) => {
      f.write(body, 3_600_000 + (i + 1) * 60_000);
      expect(f.poll(read)).toBe(OLD);
    });
    rmSync(f.file);
    expect(f.poll(read)).toBe(OLD);
    f.write(`${NEW}\n`, 7_200_000); // bad content was never recorded as seen
    expect(f.poll(read)).toBe(NEW);
  });

  it("keeps the last good id while the file cannot be read", () => {
    const f = follow(`${OLD}\n`);
    const read = f.reader();
    f.write(`${NEW}\n`, 7_200_000);
    chmodSync(f.file, 0o000); // stat works, read fails
    try {
      expect(f.poll(read)).toBe(OLD);
    } finally {
      chmodSync(f.file, 0o644);
    }
    expect(f.poll(read)).toBe(NEW);
  });

  it("picks up a file that appears after start", () => {
    const f = follow(null);
    const read = f.reader();
    expect(read()).toBeUndefined();
    f.write(`${OLD}\n`, 3_600_000);
    expect(f.poll(read)).toBe(OLD);
  });

  it("does not adopt a file that changes while it is being read", () => {
    const f = follow(`${OLD}\n`);
    let duringRead: (() => void) | undefined;
    const read = f.reader({ afterRead: () => duringRead?.() });
    f.write(`${NEW}\n`, 7_200_000);
    duringRead = () => {
      duringRead = undefined;
      f.write("2026", 10_800_000); // the writer is mid-way through the next version
    };
    expect(f.poll(read)).toBe(OLD);
    f.write(`${NEW}\n`, 14_400_000);
    expect(f.poll(read)).toBe(NEW);
  });

  it("sees a file replaced by rename even with the same mtime and size", () => {
    const f = follow(`${OLD}\n`);
    const read = f.reader();
    const staged = `${f.file}.next`;
    f.write(`${NEW}\n`, 3_600_000, staged); // same age as the first file, same length
    renameSync(staged, f.file);
    expect(f.poll(read)).toBe(NEW);
  });

  it("keeps each reader's state apart", () => {
    const a = follow(`${OLD}\n`);
    const b = follow(`${NEW}\n`);
    const readA = a.reader();
    const readB = b.reader();
    expect(readA()).toBe(OLD);
    expect(readB()).toBe(NEW);
    a.write(`${NEW}\n`, 7_200_000);
    expect(a.poll(readA)).toBe(NEW);
    expect(b.poll(readB)).toBe(NEW);
    b.write(`${OLD}\n`, 7_200_000);
    expect(b.poll(readB)).toBe(OLD);
    expect(a.poll(readA)).toBe(NEW);
  });

  // The deploy copies dist with the build's mtimes preserved (cp -p, rsync -a, tar): the new file
  // is an hour old by mtime and was written just now by ctime. The settle counts from the write.
  it.each([
    [
      "renamed over",
      (f: ReturnType<typeof follow>, stamp: Date) => {
        const staged = `${f.file}.next`;
        writeFileSync(staged, `${NEW}\n`);
        utimesSync(staged, stamp, stamp);
        renameSync(staged, f.file);
      },
    ],
    [
      "rewritten in place",
      (f: ReturnType<typeof follow>, stamp: Date) => {
        writeFileSync(f.file, `${NEW}\n`);
        utimesSync(f.file, stamp, stamp);
      },
    ],
    [
      "removed and copied",
      (f: ReturnType<typeof follow>, stamp: Date) => {
        rmSync(f.file);
        writeFileSync(f.file, `${NEW}\n`);
        utimesSync(f.file, stamp, stamp);
      },
    ],
  ])("settles a copy that keeps old mtimes: %s", (_name, install) => {
    const f = follow(`${OLD}\n`);
    let wall = Date.now();
    const read = f.production({ now: () => wall });
    install(f, new Date(Date.now() - 3_600_000));
    wall = Date.now();
    expect(f.poll(read)).toBe(OLD); // old by mtime, just written by ctime
    wall = Date.now() + WEB_BUILD_SETTLE_MS - 1_000;
    expect(f.poll(read)).toBe(OLD);
    wall = Date.now() + WEB_BUILD_SETTLE_MS + 1_000;
    expect(f.poll(read)).toBe(NEW);
  });

  it("waits for the clock to reach a file stamped in the future, plus the settle time", () => {
    const f = follow(`${OLD}\n`);
    const read = f.reader();
    f.write(`${NEW}\n`, -3_600_000); // an hour ahead of the clock
    expect(f.poll(read)).toBe(OLD);
    f.clock.at += 3_600_000 + WEB_BUILD_SETTLE_MS - 2 * WEB_BUILD_POLL_MS - 1; // 1ms short
    expect(f.poll(read)).toBe(OLD);
    expect(f.poll(read)).toBe(NEW);
  });

  it("keeps polling when the wall clock steps back", () => {
    const f = follow(`${OLD}\n`);
    const read = f.reader();
    f.clock.at -= 3_600_000; // an NTP step or a VM resume
    f.clock.skew -= 3_600_000;
    f.write(`${NEW}\n`, 3_600_000); // settled by the stepped clock
    expect(f.poll(read)).toBe(NEW);
  });

  // The reader app.ts builds is `createWebBuildReader()`: the real clock, the real monotonic
  // source, a 1 s poll and a 5 s settle, and no way to opt out of ctime. This runs exactly that,
  // on a real file, and shows the settle is not skipped for a copy that keeps an old mtime.
  it("the default reader, as app.ts builds it, polls on the real clock and settles by ctime", async () => {
    const f = follow(`${OLD}\n`);
    const read = createWebBuildReader(pathToFileURL(f.file));
    expect(read()).toBe(OLD);
    f.write(`${NEW}\n`, 3_600_000, `${f.file}.next`);
    renameSync(`${f.file}.next`, f.file);
    utimesSync(f.file, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    await new Promise((resolve) => setTimeout(resolve, WEB_BUILD_POLL_MS + 100));
    // Polled (a poll interval has passed on the real monotonic clock), and held: written just now.
    expect(read()).toBe(OLD);
  });

  // The production monotonic source: `checkedAt` must start on the same scale as `tick`. Were it
  // taken from the wall clock, `tick - checkedAt` would be hugely negative and the poll would never
  // run. Only the poll interval and the settle are shortened; both clocks are the real ones.
  it("polls with the default monotonic source after a short real wait", async () => {
    const f = follow(`${OLD}\n`);
    const read = createWebBuildReader(pathToFileURL(f.file), { pollMs: 20, settleMs: 0 });
    f.write(`${NEW}\n`, 3_600_000, `${f.file}.next`);
    renameSync(`${f.file}.next`, f.file);
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(f.file, old, old);
    expect(read()).toBe(OLD); // inside the first poll interval
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(read()).toBe(NEW);
  });

  it("adopts a file exactly settleMs old, not one millisecond sooner", () => {
    const f = follow(`${OLD}\n`);
    const read = f.reader();
    f.write(`${NEW}\n`, WEB_BUILD_SETTLE_MS - WEB_BUILD_POLL_MS); // 4 s old now, 5 s at the poll
    f.clock.at -= 1; // the poll finds it 4999 ms old
    f.clock.skew -= 1;
    expect(f.poll(read)).toBe(OLD);
    f.clock.at += 1; // and the next one exactly 5000 ms + the poll interval
    expect(f.poll(read)).toBe(NEW);
    const exact = follow(`${OLD}\n`);
    const readExact = exact.reader();
    exact.write(`${NEW}\n`, WEB_BUILD_SETTLE_MS - WEB_BUILD_POLL_MS);
    expect(exact.poll(readExact)).toBe(NEW); // exactly settleMs old at the poll
  });

  // The age is counted from ctime alone when mtime says "long ago". With the production rule, a
  // copy that kept an hour-old mtime is dated by the moment it landed, to the millisecond.
  it("dates a copy with an old mtime by its ctime, to the millisecond", () => {
    const f = follow(`${OLD}\n`);
    let wall = Date.now();
    const read = f.production({ now: () => wall });
    const staged = `${f.file}.next`;
    writeFileSync(staged, `${NEW}\n`);
    utimesSync(staged, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    renameSync(staged, f.file);
    const ctimeMs = Number(statSync(f.file, { bigint: true }).ctimeNs / 1_000_000n);
    wall = ctimeMs + WEB_BUILD_SETTLE_MS - 1;
    expect(f.poll(read)).toBe(OLD);
    wall = ctimeMs + WEB_BUILD_SETTLE_MS;
    expect(f.poll(read)).toBe(NEW);
  });

  // The other direction of max(mtime, ctime): mtime ahead of the clock, ctime now. Dating by ctime
  // alone would adopt it five seconds after the write; the rule waits for the mtime.
  it("keeps waiting for a future mtime even though its ctime has settled", () => {
    const f = follow(`${OLD}\n`);
    let wall = Date.now();
    const read = f.production({ now: () => wall });
    const aheadMs = 3_600_000;
    writeFileSync(f.file, `${NEW}\n`);
    // A whole second, so utimes (which takes float seconds) stores exactly this mtime.
    const ahead = new Date(Math.floor((Date.now() + aheadMs) / 1000) * 1000);
    utimesSync(f.file, ahead, ahead);
    wall = Date.now() + WEB_BUILD_SETTLE_MS + 1_000; // ctime is 6 s old, mtime is an hour ahead
    expect(f.poll(read)).toBe(OLD);
    wall = ahead.getTime() + WEB_BUILD_SETTLE_MS - 1;
    expect(f.poll(read)).toBe(OLD);
    wall = ahead.getTime() + WEB_BUILD_SETTLE_MS;
    expect(f.poll(read)).toBe(NEW);
  });
});
