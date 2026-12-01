import type { Logger } from "./types.js";

/**
 * The process-wide logger, kept apart from `logger.ts` so platform-neutral modules such as
 * `bestEffort` can report through it without importing the Node logging pipeline.
 */
let current: Logger | undefined;

export function setCurrentLogger(logger: Logger): void {
  current = logger;
}

export function getCurrentLogger(): Logger | undefined {
  return current;
}
