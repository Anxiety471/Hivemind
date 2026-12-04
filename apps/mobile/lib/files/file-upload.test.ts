// @vitest-environment jsdom

import type { DriveFile } from "@rakazo/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fileContentUrl, uploadFormFields, uploadMobileFile } from "./file-upload";

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  upload: vi.fn(),
  base64: vi.fn(async (_uri: string) => "aGk="),
  fileSize: 4,
  noteServerReachable: vi.fn(),
}));

vi.mock("../api/api", () => ({
  captureApiRequestContext: async () => ({
    apiBase: "https://api.example.test",
    headers: { authorization: "Bearer token-a", "x-rakazo-space-id": "space-1" },
  }),
  currentApiBase: () => "https://api.example.test",
  noteServerReachable: state.noteServerReachable,
  selectedSpaceId: () => "space-1",
  rpc: state.rpc,
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../api/server-headers", () => ({
  serverHeadersForUrl: () => ({ "x-server-key": "key-1" }),
}));
vi.mock("expo-file-system", () => {
  class Directory {
    uri: string;
    constructor(...parts: Array<string | { uri: string }>) {
      this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
    }
    get exists() {
      return false;
    }
    create() {}
    delete() {}
  }
  class File extends Directory {
    override get exists() {
      return true;
    }
    info() {
      return { size: state.fileSize };
    }
    base64() {
      return state.base64(this.uri);
    }
    upload(url: string, options: unknown) {
      return state.upload(this.uri, url, options);
    }
    override create() {}
    writeSync() {}
    override delete() {}
  }
  return {
    Directory,
    File,
    Paths: { cache: { uri: "file:///cache" } },
    UploadType: { BINARY_CONTENT: 0, MULTIPART: 1 },
  };
});

/** What the native upload answers: the status, the raw body and the headers. */
const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
  status,
  body: JSON.stringify(body),
  headers,
});

const driveFile: DriveFile = {
  id: "file-1",
  botId: "bot-1",
  groupId: null,
  runId: null,
  folderId: null,
  source: "chat",
  name: "notes.txt",
  slug: null,
  description: null,
  mimeType: "text/plain",
  size: 4,
  hash: "hash-1",
  version: 1,
  versionCount: 1,
  trashedAt: null,
  createdAt: "2026-11-22T10:00:00.000Z",
  updatedAt: "2026-11-22T10:00:00.000Z",
  contentUrl: "/api/v1/files/file-1/content",
};

beforeEach(() => {
  state.rpc.mockReset();
  state.upload.mockReset();
  state.base64.mockReset().mockResolvedValue("aGk=");
  state.fileSize = 4;
  state.noteServerReachable.mockReset();
});

describe("mobile Drive upload", () => {
  it("puts every metadata field before the file part", () => {
    const fields = uploadFormFields({
      folderId: "folder-1",
      botId: "bot-1",
      groupId: "group-1",
      source: "chat",
      name: "notes.txt",
      description: "A note",
      mimeType: "text/plain",
      clientNonce: "nonce-1",
    });
    expect(fields).toEqual([
      ["folderId", "folder-1"],
      ["botId", "bot-1"],
      ["groupId", "group-1"],
      ["source", "chat"],
      ["name", "notes.txt"],
      ["description", "A note"],
      ["mimeType", "text/plain"],
      ["clientNonce", "nonce-1"],
    ]);
  });

  it("streams the file natively as a multipart part and accepts the Drive file answer", async () => {
    state.upload.mockResolvedValue(answer(201, driveFile));
    await expect(
      uploadMobileFile({
        uri: "file:///cache/notes.txt",
        name: "notes.txt",
        mimeType: "text/plain",
        botId: "bot-1",
        source: "chat",
        clientNonce: "nonce-1",
      }),
    ).resolves.toMatchObject({ id: "file-1" });
    expect(state.upload).toHaveBeenCalledWith(
      "file:///cache/notes.txt",
      "https://api.example.test/api/v1/files",
      expect.objectContaining({
        uploadType: 1,
        fieldName: "file",
        mimeType: "text/plain",
        headers: {
          origin: "rakazo://",
          authorization: "Bearer token-a",
          "x-rakazo-space-id": "space-1",
          "x-server-key": "key-1",
        },
        parameters: expect.objectContaining({
          botId: "bot-1",
          source: "chat",
          name: "notes.txt",
          mimeType: "text/plain",
          clientNonce: "nonce-1",
        }),
      }),
    );
  });

  it("falls back to the chat attachment RPC when the server has no Drive endpoint", async () => {
    state.upload.mockResolvedValue(answer(404, {}));
    state.rpc.mockResolvedValue({
      id: "artifact-1",
      botId: "bot-1",
      groupId: null,
      runId: null,
      name: "notes.txt",
      description: null,
      mimeType: "text/plain",
      size: 4,
      hash: "hash-1",
      version: 1,
      createdAt: "2026-11-22T10:00:00.000Z",
    });
    const uploaded = await uploadMobileFile({
      uri: "file:///cache/notes.txt",
      name: "notes.txt",
      mimeType: "text/plain",
      size: 4,
      botId: "bot-1",
      clientNonce: "nonce-1",
    });
    expect(uploaded.id).toBe("artifact-1");
    expect(state.rpc).toHaveBeenCalledWith(
      "artifacts/create",
      expect.objectContaining({
        botId: "bot-1",
        name: "notes.txt",
        contentBase64: "aGk=",
        clientNonce: "nonce-1",
      }),
      expect.objectContaining({ requestContext: expect.anything() }),
    );
  });

  it("refuses a file past the base64 fallback's limit instead of reading it", async () => {
    state.upload.mockResolvedValue(answer(404, {}));
    state.fileSize = 11 * 1024 * 1024;
    await expect(
      uploadMobileFile({
        uri: "file:///cache/movie.mp4",
        name: "movie.mp4",
        mimeType: "video/mp4",
        size: state.fileSize,
        botId: "bot-1",
      }),
    ).rejects.toMatchObject({ status: 413 });
    expect(state.base64).not.toHaveBeenCalled();
  });

  it("reports a gateway failure with the wait it asked for", async () => {
    state.upload.mockResolvedValue(
      answer(503, { message: "Server is restarting" }, { "retry-after": "2" }),
    );
    await expect(
      uploadMobileFile({
        uri: "file:///cache/notes.txt",
        name: "notes.txt",
        mimeType: "text/plain",
      }),
    ).rejects.toMatchObject({
      message: "Server is restarting",
      status: 503,
      retryAfterMs: 2_000,
    });
    expect(state.noteServerReachable).toHaveBeenCalledWith(false);
  });

  it("reports a network failure as unreachable", async () => {
    state.upload.mockRejectedValue(new TypeError("Network request failed"));
    await expect(
      uploadMobileFile({
        uri: "file:///cache/notes.txt",
        name: "notes.txt",
        mimeType: "text/plain",
      }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(state.noteServerReachable).toHaveBeenCalledWith(false);
  });

  it("reports a stored file as the server answering again", async () => {
    state.upload.mockResolvedValue(answer(201, driveFile));
    await uploadMobileFile({
      uri: "file:///cache/notes.txt",
      name: "notes.txt",
      mimeType: "text/plain",
    });
    expect(state.noteServerReachable).toHaveBeenCalledWith(true);
  });

  it("builds a content URL with the Space and a download flag", () => {
    expect(fileContentUrl("file-1", { spaceId: "space-1" })).toBe(
      "https://api.example.test/api/v1/files/file-1/content?spaceId=space-1",
    );
    expect(fileContentUrl("file-1", { spaceId: null, download: true })).toBe(
      "https://api.example.test/api/v1/files/file-1/content?download=1",
    );
  });
});
