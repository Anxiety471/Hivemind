import type { OAuthCredential } from "@earendil-works/pi-ai";
import type { PlanBalance, PlanLimitWindow } from "@rakazo/contracts";
import { readBoundedJsonResponse } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";

export const PLAN_LIMIT_MAX_BYTES = 64 * 1024;
export const PLAN_LIMIT_TIMEOUT_MS = 10_000;

/** What a provider reported for one connection; empty lists mean nothing to show. */
export type PlanLimitReading = { windows: PlanLimitWindow[]; balances: PlanBalance[] };

/** The member's own secret for a connection, in the form its provider reads it. */
export type PlanLimitSecret =
  | { kind: "oauth"; credential: OAuthCredential }
  | { kind: "api_key"; key: string };

/**
 * A provider that reports its allowances or balance. Each provider folder under
 * `providers/plan-limits/<id>/` exports one of these and says which secret it reads.
 */
export type PlanLimitSource = {
  /** The pi provider id the connection is stored under. */
  provider: string;
  /** The subscription's or account's name, which is what people know it by. */
  name: string;
  kind: PlanLimitSecret["kind"];
  read: (secret: PlanLimitSecret, fetchImpl: typeof fetch) => Promise<PlanLimitReading>;
};

/** A provider answered with an error status; the status is all a reader may act on. */
export class PlanLimitHttpError extends Error {
  constructor(readonly status: number) {
    super(`http ${status}`);
  }
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("schema");
  return value as Record<string, unknown>;
}

export function percent(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("schema");
  return Math.min(100, Math.max(0, value));
}

/** Seconds since the epoch or an ISO string; anything else is unknown. */
export function resetTime(value: unknown): string | null {
  const ms =
    typeof value === "number" ? value * 1000 : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

/** Names a window by its length: a day or less is the session, a week is weekly. */
export function periodFor(seconds: unknown): PlanLimitWindow["period"] | null {
  if (typeof seconds !== "number" || seconds <= 0) return null;
  if (seconds <= 86_400) return "session";
  if (seconds <= 8 * 86_400) return "week";
  return "month";
}

export async function getJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  const signal = AbortSignal.timeout(PLAN_LIMIT_TIMEOUT_MS);
  const response = await fetchImpl(url, {
    headers: { ...headers, accept: "application/json" },
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    await bestEffort("cancel unread response body", response.body?.cancel());
    throw new PlanLimitHttpError(response.status);
  }
  return readBoundedJsonResponse(response, PLAN_LIMIT_MAX_BYTES, signal);
}
