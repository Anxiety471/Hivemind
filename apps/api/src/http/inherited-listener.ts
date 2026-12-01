/** Systemd's `sd_listen_fds(3)` starts the descriptors it passes at 3, after the three stdio ones. */
export const FIRST_INHERITED_FD = 3;

export type InheritedListener = { fd: number };

/**
 * The listening socket systemd passed this process, when a socket unit owns it instead of the
 * service. `LISTEN_PID` must name this process: a shell keeps both variables after the descriptor
 * itself is gone, and listening on a stale number would bind the API to whatever fd that now is.
 *
 * A process systemd activated must get exactly one socket. Any other count is a broken unit, and
 * guessing is worse than stopping: serving only the first would leave the others accepting
 * connections nobody answers, and binding the port would collide with the unit.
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

/**
 * Reads the inherited socket once and clears the variables, whatever they said: a later child
 * must not take them for its own. The descriptor itself is close-on-exec once Node listens on it.
 */
export function takeInheritedListener(
  env: NodeJS.ProcessEnv = process.env,
  pid: number = process.pid,
): InheritedListener | undefined {
  const listener = inheritedListener(env, pid);
  for (const name of ["LISTEN_FDS", "LISTEN_PID", "LISTEN_FDNAMES"]) delete env[name];
  return listener;
}
