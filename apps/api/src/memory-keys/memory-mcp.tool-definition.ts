import type { McpToolDefinition } from "@rakazo/adapters";
import type { ApiKeyScope } from "@rakazo/contracts";

/** Tools that only read memory. Every key, read-only or not, sees these. */
export const MEMORY_READ_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "list_shared_notes",
    description:
      "List this Space's shared memory notes: facts and context every bot and member can rely on. Returns each note's path, revision and full text.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_bot_notes",
    description:
      "List the memory notes each bot keeps about itself and its work (MEMORY.md). Pass botId to list one bot.",
    inputSchema: {
      type: "object",
      properties: {
        botId: { type: "string", description: "A bot's id, from a previous result." },
      },
    },
  },
  {
    name: "recall_memory",
    description:
      "Find remembered facts relevant to a query. Searches shared and bot notes by words. When botId is given and a memory provider is connected, also searches that bot's semantic memory by meaning.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: 500 },
        botId: { type: "string", description: "Also search this bot's semantic memory." },
      },
      required: ["query"],
    },
  },
];

/** Tools that change memory. Only a read-and-write key is offered them. */
export const MEMORY_WRITE_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "save_shared_note",
    description:
      "Create or replace a shared memory note at path. To update a note, pass the revision you read as expectedRevision; the save is refused if it changed since.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, maxLength: 200 },
        content: { type: "string" },
        expectedRevision: { type: "integer", minimum: 1 },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "forget_shared_note",
    description: "Delete the shared memory note at path.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", minLength: 1, maxLength: 200 } },
      required: ["path"],
    },
  },
];

/** The tools a key of this scope may call, in the order they are listed. */
export function memoryToolsFor(scope: ApiKeyScope): readonly McpToolDefinition[] {
  return scope === "read_write" ? [...MEMORY_READ_TOOLS, ...MEMORY_WRITE_TOOLS] : MEMORY_READ_TOOLS;
}
