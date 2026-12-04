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

type FileVersion = { mtimeNs: bigint; ino: bigint; size: bigint };

const versionOf = (file: URL): FileVersion | undefined => {
  const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat && { mtimeNs: stat.mtimeNs, ino: stat.ino, size: stat.size };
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
 *   assets the web server serves are still being written;
 * - a change is a different mtime, inode or size (an atomic rename and an in-place rewrite alike);
 * - an empty, torn, malformed or missing file keeps the last good id, and is looked at again.
 * Each reader keeps its own state.
 */
export function createWebBuildReader(
  file: URL = DEPLOYED_WEB_BUILD_FILE,
  options: {
    now?: () => number;
    settleMs?: number;
    pollMs?: number;
    /** Test seam: runs between reading the file and checking it again. */
    afterRead?: () => void;
  } = {},
): () => string | undefined {
  const now = options.now ?? Date.now;
  const settleMs = options.settleMs ?? WEB_BUILD_SETTLE_MS;
  const pollMs = options.pollMs ?? WEB_BUILD_POLL_MS;

  let current: string | undefined;
  let adopted: FileVersion | undefined;
  let checkedAt = now();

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
    const at = now();
    if (at - checkedAt < pollMs) return current;
    checkedAt = at;
    try {
      const version = versionOf(file);
      if (!version || (adopted && sameVersion(version, adopted))) return current;
      if (at - Number(version.mtimeNs / 1_000_000n) < settleMs) return current;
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
