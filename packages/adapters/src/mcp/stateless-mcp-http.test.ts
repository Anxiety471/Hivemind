import { describe, expect, it } from "vitest";
import type { McpToolDefinition } from "./stateless-mcp-http.js";
import { serveStatelessMcpRequest } from "./stateless-mcp-http.js";

const tools: McpToolDefinition[] = [
  {
    name: "echo",
    description: "Echoes its text argument.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
];

function rpc(body: unknown): Request {
  return new Request("https://app.example.test/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify(body),
  });
}

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
};

describe("serveStatelessMcpRequest", () => {
  it("answers the handshake with the server name and tools capability, and issues no session", async () => {
    const response = await serveStatelessMcpRequest(rpc(initialize), {
      name: "hivemind-memory",
      version: "1.0.0",
      tools,
      callTool: async () => ({ text: "unused" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("mcp-session-id")).toBeNull();
    const body = (await response.json()) as {
      result: { serverInfo: { name: string }; capabilities: { tools?: object } };
    };
    expect(body.result.serverInfo.name).toBe("hivemind-memory");
    expect(body.result.capabilities.tools).toBeDefined();
  });

  it("lists exactly the tools it was given, without a prior session", async () => {
    const response = await serveStatelessMcpRequest(
      rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      { name: "hivemind-memory", version: "1.0.0", tools, callTool: async () => ({ text: "" }) },
    );
    const body = (await response.json()) as { result: { tools: McpToolDefinition[] } };
    expect(body.result.tools.map((tool) => tool.name)).toEqual(["echo"]);
  });

  it("passes the tool name and arguments to callTool and returns its text", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const response = await serveStatelessMcpRequest(
      rpc({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "echo", arguments: { text: "hi" } },
      }),
      {
        name: "hivemind-memory",
        version: "1.0.0",
        tools,
        callTool: async (name, args) => {
          calls.push({ name, args });
          return { text: `said ${String(args.text)}` };
        },
      },
    );
    expect(calls).toEqual([{ name: "echo", args: { text: "hi" } }]);
    const body = (await response.json()) as {
      result: { content: Array<{ text: string }>; isError: boolean };
    };
    expect(body.result.content[0]?.text).toBe("said hi");
    expect(body.result.isError).toBe(false);
  });

  it("reports a refused tool result as an MCP tool error", async () => {
    const response = await serveStatelessMcpRequest(
      rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "echo", arguments: {} } }),
      {
        name: "hivemind-memory",
        version: "1.0.0",
        tools,
        callTool: async () => ({ text: "This key is read-only.", isError: true }),
      },
    );
    const body = (await response.json()) as { result: { isError: boolean } };
    expect(body.result.isError).toBe(true);
  });
});
