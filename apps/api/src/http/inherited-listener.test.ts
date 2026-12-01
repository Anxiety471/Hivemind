import { spawn } from "node:child_process";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { connect, createServer } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { FIRST_INHERITED_FD, takeInheritedListener } from "./inherited-listener.js";

describe("takeInheritedListener", () => {
  it("takes the descriptor systemd passed this process", () => {
    expect(takeInheritedListener({ LISTEN_FDS: "1", LISTEN_PID: "42" }, 42)).toEqual({
      fd: FIRST_INHERITED_FD,
    });
  });

  it("ignores variables left over from another process and clears them", () => {
    const foreign: NodeJS.ProcessEnv = { LISTEN_FDS: "2", LISTEN_PID: "41" };
    expect(takeInheritedListener(foreign, 42)).toBeUndefined();
    expect(foreign).toEqual({});
    expect(takeInheritedListener({ LISTEN_FDS: "1" }, 42)).toBeUndefined();
  });

  it("refuses an activation that does not carry exactly one socket", () => {
    for (const count of ["", "0", "1.5", "2", "two"]) {
      expect(() => takeInheritedListener({ LISTEN_FDS: count, LISTEN_PID: "42" }, 42)).toThrow(
        /expects one socket/,
      );
    }
  });

  it("clears the variables after reading them", () => {
    const env: NodeJS.ProcessEnv = { LISTEN_FDS: "1", LISTEN_PID: "42", LISTEN_FDNAMES: "api" };
    expect(takeInheritedListener(env, 42)).toEqual({ fd: FIRST_INHERITED_FD });
    expect(env).toEqual({});
    expect(takeInheritedListener(env, 42)).toBeUndefined();
  });
});

// The child stands in for the service and runs the real module: it must answer on the descriptor
// after the process that bound the socket has closed its own copy, which is what keeps a restart
// from refusing connections. Node 24 runs the TypeScript file as it is.
const CHILD = `
const { takeInheritedListener } = await import(${JSON.stringify(
  new URL("./inherited-listener.ts", import.meta.url).href,
)});
const http = await import("node:http");
const listener = takeInheritedListener();
if (listener === undefined) {
  console.error("no inherited listener");
  process.exit(2);
}
const server = http.createServer((_request, response) => response.end("inherited"));
server.listen({ fd: listener.fd }, () => console.log("ready"));
`;

const owners: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  for (const owner of owners.splice(0)) owner.close();
});

describe("socket activation", () => {
  it.skipIf(process.platform === "win32")(
    "keeps serving through a descriptor the binding process handed over",
    async () => {
      // Stands in for systemd: bind, pass the descriptor, then close this process's copy.
      const owner = createServer();
      owners.push(owner);
      await new Promise<void>((resolve) => owner.listen(0, "127.0.0.1", resolve));
      const { port } = owner.address() as AddressInfo;
      const fd = (owner as unknown as { _handle?: { fd?: number } })._handle?.fd;
      if (fd === undefined) throw new Error("the bound server exposes no descriptor");

      // `$$` is this shell's pid, which exec keeps, so LISTEN_PID names the node that runs.
      const child = spawn(
        "/bin/sh",
        [
          "-c",
          'LISTEN_PID=$$ exec "$0" "$1" "$2" "$3"',
          process.execPath,
          "--input-type=module",
          "-e",
          CHILD,
        ],
        { stdio: ["ignore", "pipe", "inherit", fd], env: { ...process.env, LISTEN_FDS: "1" } },
      );
      const output = child.stdout;
      if (output === null) throw new Error("the child has no output pipe");
      const ready = new Promise<void>((resolve, reject) => {
        output.once("data", () => resolve());
        child.once("exit", (code) => reject(new Error(`child exited ${code}`)));
      });
      try {
        await ready;
        await new Promise<void>((resolve) => owner.close(() => resolve()));
        await expect(get(port)).resolves.toBe("200 inherited");
      } finally {
        child.kill();
      }
    },
    20_000,
  );
});

function get(port: number) {
  return new Promise<string>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/" }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve(`${res.statusCode} ${body}`));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

describe("@hono/node-server", () => {
  it("answers a request that names no host when it is given a default hostname", async () => {
    const app = new Hono();
    app.get("/", (context) => context.text("ok"));
    // Without hostname the request URL has no base and Hono answers 400 "Missing host header".
    const server = createAdaptorServer({ fetch: app.fetch, hostname: "127.0.0.1" });
    owners.push(server as unknown as ReturnType<typeof createServer>);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    await expect(rawGet(port)).resolves.toContain("200 OK");
  });
});

function rawGet(port: number) {
  return new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.end("GET / HTTP/1.0\r\n\r\n"));
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => (data += chunk));
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
}
