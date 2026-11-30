import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/** One tool as an MCP client lists it. Execution and authorization stay with the caller. */
export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties?: Record<string, unknown>; required?: string[] };
}

export interface McpToolOutcome {
  text: string;
  isError?: boolean;
}

export interface McpHttpServer {
  name: string;
  version: string;
  /** The tools this caller may see; a request is answered from exactly this list. */
  tools: readonly McpToolDefinition[];
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolOutcome>;
}

/**
 * Answers one Streamable HTTP request from an MCP client without a session: every request builds
 * its own server, so nothing outlives the request and no session id is issued. Replies are plain
 * JSON. The caller authenticates the request before it gets here.
 */
export async function serveStatelessMcpRequest(
  request: Request,
  server: McpHttpServer,
): Promise<Response> {
  const mcp = new Server(
    { name: server.name, version: server.version },
    { capabilities: { tools: {} } },
  );
  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...server.tools] }));
  mcp.setRequestHandler(CallToolRequestSchema, async (call) => {
    const outcome = await server.callTool(call.params.name, call.params.arguments ?? {});
    return {
      content: [{ type: "text" as const, text: outcome.text }],
      isError: outcome.isError ?? false,
    };
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await mcp.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await mcp.close();
  }
}
