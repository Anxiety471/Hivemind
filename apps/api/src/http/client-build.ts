import { readFileSync, statSync } from "node:fs";
import type { MinimumClientBuilds } from "@rakazo/contracts";
import {
  CLIENT_BUILD_HEADER,
  CLIENT_UPDATE_REQUIRED,
  CLIENT_UPDATE_REQUIRED_STATUS,
  clientUpdateRequired,
  isBuildId,
  SERVER_BUILD_HEADER,
} from "@rakazo/contracts";
import type { MiddlewareHandler } from "hono";

/** The id file must be this old before a new id is announced (the build is still writing assets). */
export const WEB_BUILD_SETTLE_MS = 5_000;
/** The file is looked at no more often than this. */
export const WEB_BUILD_POLL_MS = 1_000;

const DEPLOYED_WEB_BUILD_FILE = new URL("../../web/dist/build-id", import.meta.url);

/** `ctimeNs` is not part of the identity (a chmod moves it); it only dates the last change. */
type FileVersion = { mtimeNs: bigint; ctimeNs: bigint; ino: bigint; size: bigint };

const versionOf = (file: URL): FileVersion | undefined => {
  const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat && { mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs, ino: stat.ino, size: stat.size };
};
const sameVersion = (a: FileVersion, b: FileVersion | undefined) =>
  b !== undefined && a.mtimeNs === b.mtimeNs && a.ino === b.ino && a.size === b.size;

/**
 * Follows the deployed web build's id file. The web build ships beside the API, so its id file is
 * the one source of truth; dev servers and images without a web build have none and the handshake
 * stays quiet.
 *
 * The web build rewrites the file after a running API has started, so reading it once left every
 * proxied answer naming a stale build (and disagreeing with the Go gateway, which follows the same
 * file; apps/api-go/internal/buildid). The returned function is cheap to call per request: it
 * looks at the file at most once per `pollMs`, and
 * - the id the process starts with is adopted whatever the file's age;
 * - a later id is adopted only once the file is `settleMs` old: the build emits it while the
 *   assets the web server serves are still being written. Its age counts from the later of its
 *   mtime and ctime: a deploy that copies `dist` keeps the build's old mtimes (cp -p, rsync -a,
 *   tar) but cannot keep ctime, which is when the copy landed. A file stamped in the future (a
 *   skewed build host) waits until the clock reaches it plus `settleMs`, the safe direction;
 * - a change is a different mtime, inode or size (an atomic rename and an in-place rewrite alike);
 * - an empty, torn, malformed or missing file keeps the last good id, and is looked at again.
 * Each reader keeps its own state.
 */
export function createWebBuildReader(
  file: URL = DEPLOYED_WEB_BUILD_FILE,
  options: {
    /** Wall clock in ms, for the file's age. */
    now?: () => number;
    /** Monotonic ms for the poll throttle, so a clock step cannot freeze or flood the polling. */
    monotonic?: () => number;
    /** Test seam: age from mtime alone, so a test places the settle boundary exactly. */
    mtimeOnly?: boolean;
    settleMs?: number;
    pollMs?: number;
    /** Test seam: runs between reading the file and checking it again. */
    afterRead?: () => void;
  } = {},
): () => string | undefined {
  const now = options.now ?? Date.now;
  const monotonic = options.monotonic ?? (() => performance.now());
  const settleMs = options.settleMs ?? WEB_BUILD_SETTLE_MS;
  const pollMs = options.pollMs ?? WEB_BUILD_POLL_MS;

  let current: string | undefined;
  let adopted: FileVersion | undefined;
  let checkedAt = monotonic();

  /** The id in the file if it is complete and did not change while it was read. */
  const readStable = (version: FileVersion): string | undefined => {
    const build = readFileSync(file, "utf8").trim();
    options.afterRead?.();
    return isBuildId(build) && sameVersion(version, versionOf(file)) ? build : undefined;
  };

  try {
    const version = versionOf(file);
    const build = version && readStable(version);
    if (version && build) {
      current = build;
      adopted = version;
    }
  } catch {
    // no id yet
  }

  return () => {
    const tick = monotonic();
    if (tick - checkedAt < pollMs) return current;
    checkedAt = tick;
    try {
      const version = versionOf(file);
      if (!version || (adopted && sameVersion(version, adopted))) return current;
      const changedNs =
        options.mtimeOnly || version.mtimeNs >= version.ctimeNs ? version.mtimeNs : version.ctimeNs;
      if (now() - Number(changedNs / 1_000_000n) < settleMs) return current;
      const build = readStable(version);
      if (build) {
        current = build;
        adopted = version;
      }
    } catch {
      // gone or unreadable mid-rebuild: keep the last good id
    }
    return current;
  };
}

/** Names the deployed web build on every reply and refuses clients older than their minimum. */
export function clientBuildMiddleware(options: {
  /** The deployed web build id now; see `createWebBuildReader`. */
  webBuild: () => string | undefined;
  minimums: MinimumClientBuilds;
}): MiddlewareHandler {
  return async (c, next) => {
    const webBuild = options.webBuild();
    if (clientUpdateRequired(c.req.header(CLIENT_BUILD_HEADER), options.minimums)) {
      // The oRPC error shape, so web and mobile clients read it like any other RPC failure.
      return c.json(
        {
          json: {
            defined: false,
            code: CLIENT_UPDATE_REQUIRED,
            status: CLIENT_UPDATE_REQUIRED_STATUS,
            message: "Update required",
          },
        },
        CLIENT_UPDATE_REQUIRED_STATUS,
        {
          "cache-control": "no-store",
          ...(webBuild ? { [SERVER_BUILD_HEADER]: webBuild } : {}),
        },
      );
    }
    await next();
    if (webBuild) c.header(SERVER_BUILD_HEADER, webBuild);
  };
}
