import type { McpToolOutcome } from "@rakazo/adapters";
import { installMcpScript, serveStatelessMcpRequest } from "@rakazo/adapters";
import { runAsTenant } from "@rakazo/db";
import type { Hono } from "hono";
import { authenticateApiKey } from "./api-keys.js";
import { memoryToolsFor } from "./memory-mcp.tool-definition.js";
import type { MemoryMcpDeps } from "./memory-mcp-tools.js";
import { callMemoryTool } from "./memory-mcp-tools.js";

/** The memory endpoint. Under /api so every deployment already routes it to the API. */
export const MEMORY_MCP_PATH = "/api/mcp";
/** The installer. The server fills in its own origin, so the one-line command needs no setup. */
export const INSTALL_MCP_PATH = "/install-mcp.sh";
const MAX_MCP_REQUEST_BYTES = 1_000_000;

function bearerSecret(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return match?.[1] ?? null;
}

/**
 * Mounts the remote memory endpoint and its installer. Every MCP request needs a live key:
 * without one, nothing answers, not even the handshake or the tool list.
 */
export function mountMemoryMcp(app: Hono, deps: MemoryMcpDeps & { webOrigin: string }) {
  const origin = new URL(deps.webOrigin).origin;
  app.get(INSTALL_MCP_PATH, (c) =>
    c.body(installMcpScript(origin), 200, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    }),
  );
  app.all(MEMORY_MCP_PATH, async (c) => {
    const secret = bearerSecret(c.req.header("authorization"));
    const auth = secret ? await authenticateApiKey(deps.prisma, secret) : null;
    if (!auth) {
      return c.json({ error: "A valid memory API key is required." }, 401, {
        "cache-control": "no-store",
        "www-authenticate": 'Bearer realm="hivemind-memory"',
      });
    }
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > MAX_MCP_REQUEST_BYTES) {
      return c.json({ error: "Request body is too large." }, 413, { "cache-control": "no-store" });
    }
    const response = await runAsTenant(
      { spaceId: auth.actor.spaceId, userId: auth.actor.userId },
      () =>
        serveStatelessMcpRequest(c.req.raw, {
          name: "hivemind-memory",
          version: "1.0.0",
          tools: memoryToolsFor(auth.scope),
          callTool: (name, args): Promise<McpToolOutcome> => callMemoryTool(deps, auth, name, args),
        }),
    );
    response.headers.set("cache-control", "no-store");
    return response;
  });
}
