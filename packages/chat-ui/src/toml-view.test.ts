import { describe, expect, it } from "vitest";
import { loadTomlView } from "./toml-view";

describe("loadTomlView", () => {
  it("reads TOML sections and keys as a view", async () => {
    const view = await loadTomlView('[server]\nhost = "127.0.0.1"\nport = 3100');
    expect(view).toEqual({
      type: "group",
      entries: [
        {
          key: "server",
          label: "Server",
          value: {
            type: "group",
            entries: [
              { key: "host", label: "Host", value: { type: "text", text: "127.0.0.1" } },
              { key: "port", label: "Port", value: { type: "number", text: "3100" } },
            ],
          },
        },
      ],
    });
  });

  it("gives null for TOML that does not parse, so the text stays", async () => {
    expect(await loadTomlView("[server\nhost = ")).toBeNull();
  });
});
