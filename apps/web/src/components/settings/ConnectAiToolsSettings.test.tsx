import { describe, expect, it } from "vitest";
import { aiToolsInstall } from "./ConnectAiToolsSettings";

describe("aiToolsInstall", () => {
  it("builds the install command and the mcp.json entry for the origin the app is on", () => {
    const install = aiToolsInstall("https://bots.example.test", "rkm_example-key");
    expect(install.command).toBe("curl -fsSL https://bots.example.test/install-mcp.sh | sh");
    expect(JSON.parse(install.mcpJson)).toEqual({
      mcpServers: {
        "hivemind-memory": {
          url: "https://bots.example.test/api/mcp",
          headers: { Authorization: "Bearer rkm_example-key" },
        },
      },
    });
  });

  it("keeps the key out of the one-line command", () => {
    const install = aiToolsInstall("https://bots.example.test", "rkm_example-key");
    expect(install.command).not.toContain("rkm_");
  });
});
