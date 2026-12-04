import type { TrustedOriginEnv } from "../auth/trusted-origins.js";
import { isTrustedOrigin } from "../auth/trusted-origins.js";

/**
 * SameSite=Lax still sends cookies on a form post from a sibling subdomain, and the RPC
 * handler reads form bodies as full input, so a cookie request must come from a trusted page.
 */
export function crossSiteCookieRequest(request: Request, env: TrustedOriginEnv): boolean {
  if (!request.headers.has("cookie")) return false;
  if (request.headers.get("authorization")?.startsWith("Bearer ")) return false;
  const origin = request.headers.get("origin");
  return origin !== null && !isTrustedOrigin(origin, env);
}
