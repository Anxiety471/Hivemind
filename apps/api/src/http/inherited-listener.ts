/** Systemd's `sd_listen_fds(3)` starts the descriptors it passes at 3, after the three stdio ones. */
export const FIRST_INHERITED_FD = 3;

export type InheritedListener = { fd: number };

/**
 * The listening socket systemd passed this process, when a socket unit owns it instead of the
 * service. `LISTEN_PID` must name this process: a shell keeps both variables after the descriptor
 * itself is gone, and listening on a stale number would bind the API to whatever fd that now is.
 *
 * A process systemd activated must get exactly one socket. Any other count is a broken unit, and
 * guessing which descriptor to serve would either bind the wrong socket or collide with the unit
 * over the port, so it throws instead.
 */
export function inheritedListener(
  env: NodeJS.ProcessEnv,
  pid: number,
): InheritedListener | undefined {
  if (env.LISTEN_PID !== String(pid)) return undefined;
  const count = env.LISTEN_FDS;
  if (count === undefined) return undefined;
  if (count !== "1") {
    throw new Error(
      `systemd passed LISTEN_FDS=${JSON.stringify(count)}; this service expects one socket`,
    );
  }
  return { fd: FIRST_INHERITED_FD };
}

/** Reads the inherited socket once and clears the variables, so a child cannot inherit them. */
export function takeInheritedListener(
  env: NodeJS.ProcessEnv = process.env,
  pid: number = process.pid,
): InheritedListener | undefined {
  const listener = inheritedListener(env, pid);
  if (listener === undefined) return undefined;
  delete env.LISTEN_FDS;
  delete env.LISTEN_PID;
  delete env.LISTEN_FDNAMES;
  return listener;
}
