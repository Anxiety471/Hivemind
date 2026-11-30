import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installMcpScript } from "./install-mcp.script.js";

// Runs the served installer for real, under a throwaway HOME and a PATH that holds only the
// utilities it needs, so the result never depends on what this machine has installed.
const ORIGIN = "https://bots.example.test";
const MCP_URL = `${ORIGIN}/api/mcp`;
const KEY = "rkm_TestKey-0123456789abcdef";
const UTILITIES = [
  "awk",
  "basename",
  "cat",
  "chmod",
  "cmp",
  "cp",
  "date",
  "dirname",
  "grep",
  "head",
  "mkdir",
  "mv",
  "rm",
  "sed",
  "tr",
  "uname",
];
const vscodeFile =
  process.platform === "darwin"
    ? "Library/Application Support/Code/User/mcp.json"
    : ".config/Code/User/mcp.json";

let root: string;
let home: string;
let script: string;

function which(name: string): string | undefined {
  const found = spawnSync("which", [name], { encoding: "utf8" }).stdout.trim();
  return found || undefined;
}

/** A directory of symlinks: the utilities, plus node or python3 when asked for. */
function commandDir(runtime: "node" | "python3"): string {
  const dir = path.join(root, `bin-${runtime}`);
  if (existsSync(dir)) return dir;
  mkdirSync(dir, { recursive: true });
  for (const name of UTILITIES) {
    const found = which(name);
    if (found) symlinkSync(found, path.join(dir, name));
  }
  const target = runtime === "node" ? process.execPath : which("python3");
  if (target) symlinkSync(target, path.join(dir, runtime));
  return dir;
}

function run(args: string[], options: { runtime?: "node" | "python3"; key?: string | null } = {}) {
  const env: Record<string, string> = {
    HOME: home,
    PATH: commandDir(options.runtime ?? "node"),
  };
  if (options.key !== null) env.RAKAZO_MEMORY_KEY = options.key ?? KEY;
  return spawnSync("/bin/sh", [script, ...args], { env, encoding: "utf8" });
}

function write(relative: string, content: string) {
  const file = path.join(home, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function read(relative: string): string {
  return readFileSync(path.join(home, relative), "utf8");
}

function backupsOf(relative: string): string[] {
  const dir = path.dirname(path.join(home, relative));
  const base = path.basename(relative);
  return readdirSync(dir).filter((name) => name.startsWith(`${base}.rakazo-backup-`));
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "rakazo-install-"));
  home = path.join(root, "home");
  mkdirSync(home);
  script = path.join(root, "install-mcp.sh");
  writeFileSync(script, installMcpScript(ORIGIN));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("install-mcp.sh", () => {
  it("is served with this origin filled in and no template placeholder left", () => {
    const text = installMcpScript(ORIGIN);
    expect(text).toContain(`RAKAZO_ORIGIN="${ORIGIN}"`);
    expect(text).not.toContain("@@RAKAZO_ORIGIN@@");
    expect(text.startsWith("#!/bin/sh\n")).toBe(true);
  });

  it("prints a generic mcpServers entry without a key when none is set", () => {
    const result = run(["--print"], { key: null });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      mcpServers: {
        "rakazo-memory": {
          url: MCP_URL,
          headers: { Authorization: "Bearer PASTE_KEY_HERE" },
        },
      },
    });
  });

  it("merges one entry into each tool's own config and keeps everything else", () => {
    write(
      ".cursor/mcp.json",
      JSON.stringify({ mcpServers: { other: { url: "https://x.test/mcp" } } }, null, 2),
    );
    write(".gemini/settings.json", JSON.stringify({ theme: "dark", mcpServers: {} }));
    write(
      ".codex/config.toml",
      'model = "gpt-test"\n\n[mcp_servers.other]\nurl = "https://o.test"\n',
    );
    write(
      ".config/opencode/opencode.json",
      JSON.stringify({ mcp: { servers: { mine: { type: "local", command: ["x"] } } } }),
    );
    mkdirSync(path.join(home, ".codeium/windsurf"), { recursive: true });
    write(vscodeFile, '// kept by the user\n{"servers":{}}\n');

    const result = run([
      "--client",
      "cursor",
      "--client",
      "gemini",
      "--client",
      "codex",
      "--client",
      "opencode",
      "--client",
      "windsurf",
    ]);
    expect(result.status).toBe(0);

    const cursor = JSON.parse(read(".cursor/mcp.json"));
    expect(cursor.mcpServers.other).toEqual({ url: "https://x.test/mcp" });
    expect(cursor.mcpServers["rakazo-memory"]).toEqual({
      url: MCP_URL,
      headers: { Authorization: `Bearer ${KEY}` },
    });
    const gemini = JSON.parse(read(".gemini/settings.json"));
    expect(gemini.theme).toBe("dark");
    expect(gemini.mcpServers["rakazo-memory"]).toEqual({
      httpUrl: MCP_URL,
      headers: { Authorization: `Bearer ${KEY}` },
    });
    const codex = read(".codex/config.toml");
    expect(codex).toContain('model = "gpt-test"');
    expect(codex).toContain("[mcp_servers.other]");
    expect(codex).toContain("[mcp_servers.rakazo-memory]");
    expect(codex).toContain(`http_headers = { Authorization = "Bearer ${KEY}" }`);
    const opencode = JSON.parse(read(".config/opencode/opencode.json"));
    expect(opencode.mcp.servers.mine).toEqual({ type: "local", command: ["x"] });
    expect(opencode.mcp.servers["rakazo-memory"]).toEqual({
      type: "remote",
      url: MCP_URL,
      headers: { Authorization: `Bearer ${KEY}` },
    });
    const windsurf = JSON.parse(read(".codeium/windsurf/mcp_config.json"));
    expect(windsurf.mcpServers["rakazo-memory"]).toEqual({
      serverUrl: MCP_URL,
      headers: { Authorization: `Bearer ${KEY}` },
    });
  });

  it("backs up a file before changing it, keeps the key file private, and changes nothing on a rerun", () => {
    const original = JSON.stringify({ mcpServers: {} });
    write(".cursor/mcp.json", original);
    mkdirSync(path.join(home, ".cursor"), { recursive: true });

    expect(run(["--client", "cursor"]).status).toBe(0);
    const backups = backupsOf(".cursor/mcp.json");
    expect(backups).toHaveLength(1);
    expect(readFileSync(path.join(home, ".cursor", backups[0]!), "utf8")).toBe(original);
    expect(run(["--client", "cursor"]).status).toBe(0);
    expect(backupsOf(".cursor/mcp.json")).toHaveLength(1);
    expect(run(["--client", "cursor"]).stdout).toContain("already set up");
    expect(
      readdirSync(path.join(home, ".cursor")).filter((name) => name.includes(".rakazo-new-")),
    ).toEqual([]);
    if (process.platform !== "win32") {
      expect(statSync(path.join(home, ".cursor/mcp.json")).mode & 0o777).toBe(0o600);
    }
  });

  it("uninstalls only the entry it added", () => {
    write(
      ".cursor/mcp.json",
      JSON.stringify({ mcpServers: { other: { url: "https://x.test/mcp" } } }),
    );
    write(".codex/config.toml", 'model = "gpt-test"\n');
    expect(run(["--client", "cursor", "--client", "codex"]).status).toBe(0);

    const result = run(["--uninstall", "--client", "cursor", "--client", "codex"]);
    expect(result.status).toBe(0);
    expect(JSON.parse(read(".cursor/mcp.json"))).toEqual({
      mcpServers: { other: { url: "https://x.test/mcp" } },
    });
    expect(read(".codex/config.toml")).not.toContain("rakazo-memory");
    expect(read(".codex/config.toml")).toContain('model = "gpt-test"');
  });

  it("never overwrites a same-named entry it did not add", () => {
    const theirs = { url: "https://someone-else.test/mcp" };
    write(".cursor/mcp.json", JSON.stringify({ mcpServers: { "rakazo-memory": theirs } }));
    const result = run(["--client", "cursor"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("did not add");
    expect(JSON.parse(read(".cursor/mcp.json")).mcpServers["rakazo-memory"]).toEqual(theirs);
  });

  it("leaves a file it cannot parse, such as JSON with comments, unchanged", () => {
    const text = '// notes\n{"servers":{}}\n';
    write(vscodeFile, text);
    const result = run(["--client", "vscode"]);
    expect(result.stderr).toContain("not plain JSON");
    expect(read(vscodeFile)).toBe(text);
  });

  it("edits JSON with python3 when node is not installed", () => {
    write(".gemini/settings.json", JSON.stringify({ theme: "dark" }));
    const result = run(["--client", "gemini"], { runtime: "python3" });
    expect(result.status).toBe(0);
    const gemini = JSON.parse(read(".gemini/settings.json"));
    expect(gemini.theme).toBe("dark");
    expect(gemini.mcpServers["rakazo-memory"].httpUrl).toBe(MCP_URL);
  });

  it("refuses a value that is not a memory key and writes nothing", () => {
    write(".cursor/mcp.json", "{}");
    const result = run(["--client", "cursor"], { key: "not-a-key" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("not a memory key");
    expect(read(".cursor/mcp.json")).toBe("{}");
  });

  it("rejects an unknown client name", () => {
    const result = run(["--client", "notepad"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unknown client");
  });

  it("tells the user where to go when no tool is found", () => {
    const result = run([]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--print");
    expect(existsSync(path.join(home, ".cursor"))).toBe(false);
  });
});
