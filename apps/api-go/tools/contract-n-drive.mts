/**
 * Lane N cases: Space Drive reads — files.list, files.get, files.folderTree,
 * files.changes, artifacts.get, artifacts.getById.
 *
 * The fixture is one Space of bots, groups, a folder tree (including a foreign
 * parent and a cycle) and artifacts covering every filter and sort. Artifact
 * bytes are seeded into the shared data dir the gateway also reads (contract.mts
 * starts it with DATA_DIR=<the harness dataDir>), plaintext for most cases and
 * RKZA-sealed for the encrypted-content case. `__s-<key>__` expands to
 * `<userId>-<key>` (withIds), so a case's own ids are all it ever touches.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Case, Seeded } from "./contract.mts";

type System = any;

/** base instant: every fixture timestamp is fixed, so both sides compare literally. */
const BASE = Date.UTC(2026, 4, 1, 12, 0, 0, 0);
const at = (minutes: number) => new Date(BASE + minutes * 60_000);

const ISO = (minutes: number) => at(minutes).toISOString();

export function laneNDriveCases(
  system: System,
  dataDir: string,
  sealArtifactBlob?: (spaceId: string, fileId: string, bytes: Uint8Array) => Promise<Buffer>,
): Case[] {
  const id = (seeded: Seeded, key: string) => `${seeded.userId}-${key}`;
  const space = (seeded: Seeded, index: 0 | 1 | 2) => seeded.spaces[index];

  const bot = (seeded: Seeded, key: string, spaceIndex: 0 | 1 | 2 = 0, extra = {}) =>
    system.bot.create({
      data: {
        id: id(seeded, key),
        spaceId: space(seeded, spaceIndex),
        userId: seeded.userId,
        name: key,
        color: "blue",
        ...extra,
      },
    });

  const group = (seeded: Seeded, key: string, botKeys: string[], extra = {}) =>
    system.chatGroup.create({
      data: {
        id: id(seeded, key),
        spaceId: space(seeded, 0),
        userId: seeded.userId,
        name: `Group ${key}`,
        ...extra,
      },
    }).then(async (created: { id: string }) => {
      for (const botKey of botKeys) {
        await system.chatGroupMember.create({
          data: { id: `${created.id}-${botKey}`, groupId: created.id, botId: id(seeded, botKey) },
        });
      }
      return created;
    });

  const folder = (
    seeded: Seeded,
    key: string,
    name: string,
    spaceIndex: 0 | 1 | 2 = 0,
    extra: Record<string, unknown> = {},
  ) =>
    system.fileFolder.create({
      data: {
        id: id(seeded, key),
        spaceId: space(seeded, spaceIndex),
        createdByUserId: seeded.userId,
        name,
        createdAt: at(0),
        updatedAt: at(0),
        ...extra,
      },
    });

  const file = (seeded: Seeded, key: string, extra: Record<string, unknown> = {}) =>
    system.artifact.create({
      data: {
        id: id(seeded, key),
        spaceId: space(seeded, 0),
        userId: seeded.userId,
        name: "file.txt",
        description: null,
        mimeType: "text/plain",
        size: 5,
        hash: "h",
        storageKey: `nblob-${key}`,
        version: 1,
        createdAt: at(0),
        updatedAt: at(0),
        ...extra,
      },
    });

  const blobPath = (spaceId: string, key: string) => join(dataDir, "artifacts", spaceId, key);
  const writeBlob = async (spaceId: string, key: string, bytes: Uint8Array) => {
    await mkdir(join(dataDir, "artifacts", spaceId), { recursive: true });
    await writeFile(blobPath(spaceId, key), bytes);
  };

  /** The shared fixture: two Spaces, bots, groups, a folder tree and files. */
  const seedDrive = async (seeded: Seeded) => {
    const s0 = space(seeded, 0);
    const s1 = space(seeded, 1);
    await bot(seeded, "fb1");
    await bot(seeded, "fb2");
    await bot(seeded, "fbar", 0, { archivedAt: at(0) });
    await bot(seeded, "fbx", 1);
    await bot(seeded, "fbx2", 1);
    await group(seeded, "fg1", ["fb1", "fb2"]);
    await group(seeded, "fg1s", ["fb1"]); // one active member: below GROUP_MEMBER_MIN
    await group(seeded, "fgar", ["fb1", "fb2"], { archivedAt: at(0) });
    await group(seeded, "fgx", ["fbx", "fbx2"], { spaceId: s1 });

    await folder(seeded, "fd1", "Alpha");
    await folder(seeded, "fd2", "Alpha two");
    await folder(seeded, "fd3", "İstanbul");
    await folder(seeded, "fd4", "istanbul2");
    await folder(seeded, "fd5", "50%_off");
    await folder(seeded, "fdt", "Trash", 0, { trashedAt: at(0) });
    // Trashed folders are outside the live-name unique index: a lower-name tie.
    await folder(seeded, "fdt2", "trash", 0, { trashedAt: at(0) });
    await folder(seeded, "fd1a", "Child", 0, { parentId: id(seeded, "fd1") });
    await folder(seeded, "fd1b", "Child two", 0, { parentId: id(seeded, "fd1") });
    await folder(seeded, "fdb", "fb1 files", 0, { botId: id(seeded, "fb1") });
    await folder(seeded, "fd6", "Elsewhere", 1);
    await folder(seeded, "fd7", "Foreign parent", 0, { parentId: id(seeded, "fd6") });
    // A cycle: two folders that are each other's parent.
    await folder(seeded, "fdc1", "Cycle A");
    await folder(seeded, "fdc2", "Cycle B", 0, { parentId: id(seeded, "fdc1") });
    await system.fileFolder.update({
      where: { id: id(seeded, "fdc1") },
      // Prisma refreshes @updatedAt on any write; pin it so both sides seed the same row.
      data: { parentId: id(seeded, "fdc2"), updatedAt: at(0) },
    });

    await file(seeded, "fn1", { name: "a.txt", size: 10, updatedAt: at(10) });
    await file(seeded, "fn1b", { name: "A.TXT", size: 20, updatedAt: at(10) });
    await file(seeded, "fn2", { name: "B.txt", size: 7, folderId: id(seeded, "fd1"), updatedAt: at(20) });
    await file(seeded, "fn3", { name: "C.txt", size: 3, folderId: id(seeded, "fd1"), updatedAt: at(5) });
    await file(seeded, "fr1", { name: "report.md", updatedAt: at(30), createdAt: at(30) });
    await file(seeded, "fr2", {
      name: "report.md",
      version: 2,
      rootArtifactId: id(seeded, "fr1"),
      createdAt: at(25),
      updatedAt: at(25),
    });
    await file(seeded, "fr3", {
      name: "report.md",
      version: 3,
      rootArtifactId: id(seeded, "fr1"),
      runId: "run-r",
      createdAt: at(6),
      updatedAt: at(6),
    });
    // The newest version's number is larger than the family's row count.
    await file(seeded, "fhi", { name: "high.txt", version: 3, updatedAt: at(4) });
    await file(seeded, "fapp", { name: "app.html", mimeType: "text/html;profile=mcp-app", updatedAt: at(3) });
    await file(seeded, "fss", { name: "shot.png", mimeType: "image/png;profile=step-screenshot", updatedAt: at(2) });
    // Not one of HIDDEN_ARTIFACT_MIME_TYPES: a file like any other.
    await file(seeded, "fpdf", {
      name: "pdf-profile.pdf",
      mimeType: "application/pdf;profile=step-screenshot",
      updatedAt: at(2),
    });
    await file(seeded, "fssc", {
      name: "shot-case.png",
      mimeType: "Image/Png;profile=step-screenshot",
      updatedAt: at(2),
    });
    await file(seeded, "ftr", {
      name: "trashed.txt",
      folderId: id(seeded, "fd1"),
      trashedAt: at(1),
      updatedAt: at(1),
    });
    await file(seeded, "fimg", { name: "pic.png", mimeType: "image/png", size: 30, updatedAt: at(7) });
    await file(seeded, "fcode", { name: "app.ts", mimeType: "text/typescript", updatedAt: at(8) });
    await file(seeded, "fdoc", { name: "doc.pdf", mimeType: "application/pdf", updatedAt: at(9) });
    await file(seeded, "farch", { name: "a.zip", mimeType: "application/zip", updatedAt: at(9) });
    await file(seeded, "fvid", { name: "clip.mp4", mimeType: "video/mp4", updatedAt: at(9) });
    await file(seeded, "faud", { name: "song.mp3", mimeType: "audio/mpeg", updatedAt: at(9) });
    await file(seeded, "fdesc", { name: "desc.txt", description: "Quarterly Report", updatedAt: at(11) });
    await file(seeded, "fslug", { name: "slug.txt", slug: "quarterly-report", updatedAt: at(11) });
    await file(seeded, "fquery", { name: "50% off.txt", updatedAt: at(12) });
    await file(seeded, "funder", { name: "under_score.txt", updatedAt: at(12) });
    await file(seeded, "fback", { name: "a\\b.txt", updatedAt: at(12) });
    await file(seeded, "fsp", { name: "spaced name.txt", updatedAt: at(12) });
    await file(seeded, "fzero", { name: "zero.txt", size: 0, updatedAt: at(14) });
    await file(seeded, "funi", {
      name: '日本語 <b> & "q" \u2028',
      mimeType: "text/plain; charset=utf-8",
      description: "d",
      size: 2147483647,
      updatedAt: at(13),
    });
    await file(seeded, "fsupp", { name: "\u{1F600}.txt", updatedAt: at(13) });
    await file(seeded, "fbmp", { name: "\uFFFD.txt", updatedAt: at(13) });
    await file(seeded, "fbot", { name: "bot.txt", botId: id(seeded, "fb1"), updatedAt: at(15) });
    await file(seeded, "fgrp", { name: "group.txt", groupId: id(seeded, "fg1"), updatedAt: at(15) });
    // contentUrl percent-encodes the id: each byte of this one is escaped or not
    // exactly as encodeURIComponent decides.
    await file(seeded, "furl$&+,;=:@!*'()", { name: "url.txt", updatedAt: at(15) });
    await file(seeded, "ftr2", { name: "gone.txt", trashedAt: at(1), updatedAt: at(1) });
    await file(seeded, "fx", {
      name: "elsewhere.txt",
      spaceId: s1,
      botId: id(seeded, "fbx"),
      storageKey: "nblob-x",
      updatedAt: at(1),
    });
    // Rows the output schemas refuse exist only in the cases that test them: one
    // such row fails every page it is on, so they cannot sit in the shared fixture.

    // artifacts.get / getById fixtures, with bytes in the shared data dir.
    const art = async (
      key: string,
      over: Record<string, unknown>,
      bytes?: Uint8Array,
      spaceId = s0,
    ) => {
      await file(seeded, key, { botId: id(seeded, "fb1"), storageKey: `nblob-${key}`, spaceId, ...over });
      if (bytes) await writeBlob(spaceId, `nblob-${key}`, bytes);
      return id(seeded, key);
    };
    await art("fart1", { name: "art1.txt", size: 14 }, Buffer.from("hello artifact"));
    await art("fart2", { name: "art2.txt", size: 999 }, Buffer.from("five!"));
    await art("fart3", { name: "art3.txt", groupId: id(seeded, "fg1"), botId: null, size: 10 }, Buffer.from("groupbody"));
    await art("farttr", { name: "arttr.txt", trashedAt: at(0) }, Buffer.from("trashed"));
    await art("fartss", { name: "artss.png", mimeType: "image/png;profile=step-screenshot" }, Buffer.from("shot"));
    await art("fartsp", { name: "artsp.txt", spaceId: s1, botId: id(seeded, "fbx") }, Buffer.from("other"), s1);
    await art("fartnoblob", { name: "noblob.txt", storageKey: "nblob-fartnoblob" });
    await art("fartzero", { name: "zero-art.txt", size: 0, storageKey: "nblob-fartzero" }, Buffer.alloc(0));
    if (sealArtifactBlob) {
      const sealed = await sealArtifactBlob(s0, id(seeded, "fartsealed"), Buffer.from("sealed body"));
      await file(seeded, "fartsealed", {
        name: "sealed.txt",
        botId: id(seeded, "fb1"),
        size: 11,
        storageKey: "nblob-fartsealed",
      });
      await writeBlob(s0, "nblob-fartsealed", sealed);
    }
  };

  /** A case's extra rows are seeded after (and on top of) the shared fixture. */
  const withSeed =
    (more?: (seeded: Seeded) => Promise<unknown>) =>
    async (seeded: Seeded) => {
      await seedDrive(seeded);
      if (more) await more(seeded);
    };

  /**
   * A case's extra rows are seeded after (and on top of) the shared fixture; the
   * `seed` field of `extra` is that extra, not the whole seed.
   */
  const caseSeed = (extra: Partial<Case>) => {
    const { seed: more, ...rest } = extra;
    return { seed: withSeed(more as ((seeded: Seeded) => Promise<unknown>) | undefined), ...rest };
  };

  const listCase = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `n-drive-list-${name}`,
    procedure: "files.list",
    input,
    ...caseSeed(extra),
  });
  const getCase = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `n-drive-get-${name}`,
    procedure: "files.get",
    input,
    ...caseSeed(extra),
  });
  const treeCase = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `n-drive-tree-${name}`,
    procedure: "files.folderTree",
    input,
    ...caseSeed(extra),
  });
  const changesCase = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `n-drive-changes-${name}`,
    procedure: "files.changes",
    input,
    ...caseSeed(extra),
  });
  const artGetCase = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `n-drive-artget-${name}`,
    procedure: "artifacts.get",
    input,
    ...caseSeed(extra),
  });
  const artByIDCase = (name: string, input: unknown, extra: Partial<Case> = {}): Case => ({
    name: `n-drive-artbyid-${name}`,
    procedure: "artifacts.getById",
    input,
    ...caseSeed(extra),
  });

  /** A cursor the server would write, or one a caller might alter. */
  const cursor = (fields: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(fields), "utf8").toString("base64url");
  const rawCursor = (text: string) => Buffer.from(text, "utf8").toString("base64url");

  return [
    // ---- files.list: shape and scope ------------------------------------------
    listCase("empty-root", {}, {
      seed: (async (seeded: Seeded) => {
        await system.fileFolder.deleteMany({ where: { spaceId: seeded.spaces[0] } });
        await system.artifact.deleteMany({ where: { spaceId: seeded.spaces[0] } });
      }) as never,
    }),
    listCase("root", {}),
    listCase("space-three-empty", {}, { space: 2 }),
    listCase("folder", { folderId: "__s-fd1__" }),
    listCase("folder-child", { folderId: "__s-fd1a__" }),
    listCase("folder-missing", { folderId: "nope" }),
    listCase("folder-other-space", { folderId: "__s-fd6__" }),
    listCase("folder-trashed", { folderId: "__s-fdt__" }),
    listCase("folder-foreign-parent", { folderId: "__s-fd7__" }),
    listCase("folder-cycle", { folderId: "__s-fdc1__" }),
    listCase("all-folders", { allFolders: true }),
    listCase("all-folders-with-folder", { allFolders: true, folderId: "__s-fd1__" }),
    listCase("bot", { botId: "__s-fb1__" }),
    listCase("bot-padded", { botId: "  __s-fb1__  " }),
    listCase("bot-blank", { botId: "  " }),
    listCase("bot-empty", { botId: "" }),
    listCase("made-by-bots", { madeByBots: true }),
    listCase("bot-and-made-by-bots", { botId: "__s-fb1__", madeByBots: true }),
    listCase("trashed", { trashed: true }),
    listCase("trashed-all-folders", { trashed: true, allFolders: true }),
    listCase("folder-and-bot", { folderId: "__s-fd1__", botId: "__s-fb1__" }),
    listCase("space-two", {}, { space: 1 }),
    listCase("extra-keys", { more: 1, 2: 3 }),

    // ---- categories: the exact MIME sets, and hidden types -------------------
    listCase("category-all", { category: "all", allFolders: true }),
    listCase("category-image", { category: "image", allFolders: true }),
    listCase("category-video", { category: "video", allFolders: true }),
    listCase("category-audio", { category: "audio", allFolders: true }),
    listCase("category-document", { category: "document", allFolders: true }),
    listCase("category-code", { category: "code", allFolders: true }),
    listCase("category-archive", { category: "archive", allFolders: true }),
    listCase(
      "only-hidden-types",
      { allFolders: true },
      {
        seed: (async (seeded: Seeded) => {
          await system.artifact.deleteMany({
            where: { spaceId: seeded.spaces[0], id: { startsWith: `${seeded.userId}-f` } },
          });
          await file(seeded, "h1", { name: "h1.html", mimeType: "text/html;profile=mcp-app" });
          await file(seeded, "h2", { name: "h2.png", mimeType: "image/png;profile=step-screenshot" });
          // Not hidden: kept, so the page is not empty.
          await file(seeded, "h3", { name: "h3.png", mimeType: "Image/Png;profile=step-screenshot" });
        }) as never,
      },
    ),

    // ---- query: ILIKE over name/description/slug, files escaped, folders not --
    listCase("query-name", { query: "report" }),
    listCase("query-case", { query: "REPORT" }),
    listCase("query-description", { query: "quarterly" }),
    listCase("query-slug", { query: "quarterly-report" }),
    listCase("query-folder-name", { query: "alp" }),
    listCase("query-wildcard-percent", { query: "50%" }),
    listCase("query-wildcard-underscore", { query: "_" }),
    listCase("query-backslash", { query: "a\\b" }),
    listCase("query-space", { query: " spaced " }),
    listCase("query-bom-space", { query: "\uFEFFspaced\uFEFF" }),
    listCase("query-empty", { query: "" }),
    listCase("query-too-long", { query: "x".repeat(201) }),
    listCase("query-trimmed-to-empty", { query: "   " }),

    // ---- sort and cursor order ----------------------------------------------
    listCase("sort-name", { sortBy: "name", allFolders: true }),
    listCase("sort-name-desc", { sortBy: "name", sortDir: "desc", allFolders: true }),
    listCase("sort-size-asc", { sortBy: "size", sortDir: "asc", allFolders: true }),
    listCase("sort-size-desc", { sortBy: "size", allFolders: true }),
    listCase("sort-updated-asc", { sortDir: "asc", allFolders: true }),
    listCase("sort-name-folder", { sortBy: "name", folderId: "__s-fd1__" }),
    listCase("limit-1-walk", { limit: 1, allFolders: true }, { paginate: true }),
    listCase("limit-2-walk", { limit: 2, allFolders: true }, { paginate: true }),
    listCase("limit-7-walk", { limit: 7, allFolders: true }, { paginate: true }),
    listCase("name-walk", { sortBy: "name", limit: 3, allFolders: true }, { paginate: true }),
    // The cursor writes a name key: JSON.stringify leaves U+2028/U+2029 literal, and
    // page 1's nextCursor is the U+2028 name's. limit 1 makes both rows a boundary.
    listCase("cursor-u2028-walk", { sortBy: "name", limit: 1 }, {
      paginate: true,
      seed: (async (seeded: Seeded) => {
        await system.artifact.deleteMany({ where: { spaceId: seeded.spaces[0] } });
        await file(seeded, "u2028a", { name: "\u2028a.txt" });
        await file(seeded, "u2029b", { name: "\u2029b.txt" });
        await file(seeded, "zzz", { name: "zzz.txt" });
      }) as never,
    }),
    listCase("size-walk", { sortBy: "size", limit: 3, allFolders: true }, { paginate: true }),
    listCase("updated-asc-walk", { sortDir: "asc", limit: 4, allFolders: true }, { paginate: true }),
    listCase("trashed-walk", { trashed: true, limit: 1 }, { paginate: true }),
    listCase("folder-walk", { folderId: "__s-fd1__", limit: 1 }, { paginate: true }),
    listCase("zero-size-walk", { sortBy: "size", limit: 5, allFolders: true }, { paginate: true }),

    // ---- cursors: what a caller can send ------------------------------------
    listCase("cursor-junk", { cursor: "junk" }),
    listCase("cursor-not-json", { cursor: rawCursor("nope") }),
    listCase("cursor-array", { cursor: rawCursor("[]") }),
    listCase("cursor-null", { cursor: rawCursor("null") }),
    listCase("cursor-no-id", { cursor: cursor({ k: ISO(10) }) }),
    listCase("cursor-empty-id", { cursor: cursor({ k: ISO(10), i: "" }) }),
    listCase("cursor-id-number", { cursor: cursor({ k: ISO(10), i: 5 }) }),
    listCase("cursor-key-number", { cursor: cursor({ k: 5, i: "__s-fn1__" }) }),
    listCase("cursor-bad-timestamp", { cursor: cursor({ k: "yesterday", i: "__s-fn1__" }) }),
    listCase("cursor-date-only", { cursor: cursor({ k: "2026-05-01", i: "__s-fn1__" }) }),
    listCase("cursor-offset", { cursor: cursor({ k: "2026-05-01T20:10:00+08:00", i: "__s-fn1__" }) }),
    listCase("cursor-hour-24", { cursor: cursor({ k: "2026-05-02T00:00:00.000Z", i: "__s-fn1__" }) }),
    listCase("cursor-past-timeclip", {
      cursor: cursor({ k: "+275760-09-13T00:00:00.001Z", i: "__s-fn1__" }),
    }),
    listCase("cursor-valid-middle", { cursor: cursor({ k: ISO(10), i: "__s-fn1b__" }), allFolders: true }),
    listCase("cursor-name-key", {
      sortBy: "name",
      cursor: cursor({ k: "a.txt", i: "__s-fn1__" }),
      allFolders: true,
    }),
    listCase("cursor-size-key", {
      sortBy: "size",
      cursor: cursor({ k: "", n: 10, i: "__s-fn1__" }),
      allFolders: true,
    }),
    listCase("cursor-size-null", {
      sortBy: "size",
      cursor: cursor({ k: "", i: "__s-fn1__" }),
      allFolders: true,
    }),
    listCase("cursor-padded", { cursor: `${cursor({ k: ISO(10), i: "__s-fn1__" })}==` }),
    listCase("cursor-standard-base64", {
      cursor: Buffer.from(JSON.stringify({ k: ISO(10), i: "zz>>??" }), "utf8").toString("base64"),
    }),

    // ---- malformed input ----------------------------------------------------
    listCase("empty-object-null-input", null),
    listCase("array-input", []),
    listCase("string-input", "x"),
    listCase("number-input", 5),
    listCase("body-missing", undefined),
    listCase("limit-0", { limit: 0 }),
    listCase("limit-101", { limit: 101 }),
    listCase("limit-fraction", { limit: 1.5 }),
    listCase("limit-string", { limit: "5" }),
    listCase("limit-null", { limit: null }),
    listCase("all-folders-string", { allFolders: "yes" }),
    listCase("made-by-bots-number", { madeByBots: 1 }),
    listCase("trashed-null", { trashed: null }),
    listCase("category-invalid", { category: "docs" }),
    listCase("category-null", { category: null }),
    listCase("sort-by-invalid", { sortBy: "createdAt" }),
    listCase("sort-by-null", { sortBy: null }),
    listCase("sort-dir-invalid", { sortDir: "up" }),
    listCase("folder-id-number", { folderId: 5 }),
    listCase("bot-id-array", { botId: [] }),
    // A present null is not an absent key: only folderId is nullable in the schema.
    listCase("null-folder-id", { folderId: null }),
    listCase("null-bot-id", { botId: null }),
    listCase("null-all-folders", { allFolders: null }),
    listCase("null-made-by-bots", { madeByBots: null }),
    listCase("null-query", { query: null }),
    listCase("null-sort-dir", { sortDir: null }),
    listCase("null-cursor-param", { cursor: null }),
    listCase("cursor-number", { cursor: 5 }),
    listCase("everything-invalid", { folderId: 5, category: "x", sortBy: "y", limit: 0 }),
    listCase("anonymous", {}, { anonymous: true }),

    // ---- output schema: a stored row outside it fails the call ---------------
    listCase("output-version-zero", { allFolders: true }, {
      seed: (async (seeded: Seeded) => {
        await file(seeded, "onlybad", { name: "v0-only.txt", version: 0 });
        await system.artifact.deleteMany({
          where: { spaceId: seeded.spaces[0], id: { startsWith: `${seeded.userId}-f` }, NOT: { id: `${seeded.userId}-onlybad` } },
        });
      }) as never,
    }),
    listCase("output-size-negative", { allFolders: true }, {
      seed: (async (seeded: Seeded) => {
        await file(seeded, "onlybad", { name: "negative-only.txt", size: -2 });
        await system.artifact.deleteMany({
          where: { spaceId: seeded.spaces[0], id: { startsWith: `${seeded.userId}-f` }, NOT: { id: `${seeded.userId}-onlybad` } },
        });
      }) as never,
    }),
    listCase("output-source-weird", { allFolders: true }, {
      seed: (async (seeded: Seeded) => {
        await file(seeded, "onlybad", { name: "weird-only.txt", source: "weird" });
        await system.artifact.deleteMany({
          where: { spaceId: seeded.spaces[0], id: { startsWith: `${seeded.userId}-f` }, NOT: { id: `${seeded.userId}-onlybad` } },
        });
      }) as never,
    }),

    // ---- files.get ----------------------------------------------------------
    getCase("root", { fileId: "__s-fn1__" }),
    getCase("in-folder", { fileId: "__s-fn2__" }),
    getCase("trashed", { fileId: "__s-ftr__" }),
    getCase("hidden-mcp-app", { fileId: "__s-fapp__" }),
    getCase("hidden-screenshot", { fileId: "__s-fss__" }),
    getCase("deep-version", { fileId: "__s-fhi__" }),
    getCase("bot-file", { fileId: "__s-fbot__" }),
    getCase("unknown", { fileId: "nope" }),
    getCase("other-space", { fileId: "__s-fx__" }),
    getCase("special-content-url", { fileId: "__user__-furl$&+,;=:@!*'()" }),
    getCase("empty-id", { fileId: "" }),
    getCase("id-number", { fileId: 5 }),
    getCase("id-null", { fileId: null }),
    getCase("no-input", undefined),
    getCase("null-input", null),
    getCase("array-input", []),
    getCase("extra-keys", { fileId: "__s-fn1__", more: 1 }),
    getCase("anonymous", { fileId: "__s-fn1__" }, { anonymous: true }),
    getCase("output-version-zero", { fileId: "__s-badget1__" }, {
      seed: (async (seeded: Seeded) => {
        await file(seeded, "badget1", { name: "v0.txt", version: 0 });
      }) as never,
    }),
    getCase("output-size-negative", { fileId: "__s-badget2__" }, {
      seed: (async (seeded: Seeded) => {
        await file(seeded, "badget2", { name: "negative.txt", size: -1 });
      }) as never,
    }),

    // ---- files.folderTree ---------------------------------------------------
    treeCase("all", {}),
    treeCase("empty", {}, {
      seed: (async (seeded: Seeded) => {
        await system.fileFolder.deleteMany({ where: { spaceId: seeded.spaces[0] } });
      }) as never,
    }),
    treeCase("input-ignored", { more: 1 }),
    treeCase("null-input", null),
    treeCase("space-two", {}, { space: 1 }),
    treeCase("anonymous", {}, { anonymous: true }),

    // ---- files.changes ------------------------------------------------------
    changesCase("populated", {}),
    changesCase("trashed", {}),
    changesCase("empty", {}, {
      seed: (async (seeded: Seeded) => {
        await system.fileFolder.deleteMany({ where: { spaceId: seeded.spaces[0] } });
        await system.artifact.deleteMany({ where: { spaceId: seeded.spaces[0] } });
      }) as never,
    }),
    changesCase("limit-1-walk", { limit: 1 }, { paginate: true }),
    changesCase("limit-2-walk", { limit: 2 }, { paginate: true }),
    changesCase("limit-200", { limit: 200 }),
    changesCase("hidden-included", {}, {
      seed: (async (seeded: Seeded) => {
        await system.artifact.deleteMany({
          where: { spaceId: seeded.spaces[0], id: { startsWith: `${seeded.userId}-f` } },
        });
        await system.fileFolder.deleteMany({ where: { spaceId: seeded.spaces[0] } });
        await file(seeded, "h1", { name: "h1.html", mimeType: "text/html;profile=mcp-app", updatedAt: at(1) });
        await file(seeded, "h2", { name: "h2.png", mimeType: "image/png;profile=step-screenshot", updatedAt: at(2) });
      }) as never,
    }),
    changesCase("negative-size", {}, {
      seed: (async (seeded: Seeded) => {
        await system.artifact.deleteMany({ where: { spaceId: seeded.spaces[0] } });
        await file(seeded, "bad", { name: "bad.txt", size: -1, updatedAt: at(1) });
      }) as never,
    }),
    changesCase("zero-version", {}, {
      seed: (async (seeded: Seeded) => {
        await system.artifact.deleteMany({ where: { spaceId: seeded.spaces[0] } });
        await file(seeded, "bad", { name: "bad.txt", version: 0, updatedAt: at(1) });
      }) as never,
    }),
    changesCase("limit-0", { limit: 0 }),
    changesCase("limit-201", { limit: 201 }),
    changesCase("limit-fraction", { limit: 2.5 }),
    changesCase("cursor-junk", { cursor: "junk" }),
    changesCase("cursor-null", { cursor: null }),
    changesCase("limit-null", { limit: null }),
    changesCase("cursor-no-id", { cursor: cursor({ k: ISO(1) }) }),
    changesCase("cursor-bad-timestamp", { cursor: cursor({ k: "soon", i: "x" }) }),
    changesCase("cursor-date-only", { cursor: cursor({ k: "2026-05-01", i: "zzz" }) }),
    // V8's ES5 parser takes an offset without the colon; both sides must agree on
    // the instant, not just the status.
    changesCase("cursor-offset-no-colon", {
      cursor: cursor({ k: "2026-05-01T00:00:00+0530", i: "zzz" }),
    }),
    changesCase("cursor-past-timeclip", {
      cursor: cursor({ k: "+275760-09-13T00:00:00.001Z", i: "x" }),
    }),
    changesCase("cursor-middle", { cursor: cursor({ k: ISO(2), i: "__s-fr3__" }) }),
    changesCase("no-input", undefined),
    changesCase("null-input", null),
    changesCase("array-input", []),
    changesCase("extra-keys", { more: 1 }),
    changesCase("space-two", {}, { space: 1 }),
    changesCase("anonymous", {}, { anonymous: true }),

    // ---- artifacts.get ------------------------------------------------------
    artGetCase("bot", { botId: "__s-fb1__", artifactId: "__s-fart1__" }),
    artGetCase("bot-other-file", { botId: "__s-fb2__", artifactId: "__s-fart1__" }),
    artGetCase("bot-size-from-row", { botId: "__s-fb1__", artifactId: "__s-fart2__" }),
    artGetCase("group", { groupId: "__s-fg1__", artifactId: "__s-fart3__" }),
    artGetCase("group-other-artifact", { groupId: "__s-fg1__", artifactId: "__s-fart1__" }),
    artGetCase("bot-missing", { botId: "nope", artifactId: "__s-fart1__" }),
    artGetCase("bot-archived", { botId: "__s-fbar__", artifactId: "__s-fart1__" }),
    artGetCase("bot-other-space", { botId: "__s-fbx__", artifactId: "__s-fart1__" }),
    artGetCase("group-missing", { groupId: "nope", artifactId: "__s-fart3__" }),
    artGetCase("group-one-member", { groupId: "__s-fg1s__", artifactId: "__s-fart3__" }),
    artGetCase("group-archived", { groupId: "__s-fgar__", artifactId: "__s-fart3__" }),
    artGetCase("group-other-space", { groupId: "__s-fgx__", artifactId: "__s-fart3__" }),
    artGetCase("both-targets", { botId: "__s-fb1__", groupId: "__s-fg1__", artifactId: "__s-fart1__" }),
    artGetCase("neither-target", { artifactId: "__s-fart1__" }),
    artGetCase("unknown-artifact", { botId: "__s-fb1__", artifactId: "nope" }),
    artGetCase("trashed", { botId: "__s-fb1__", artifactId: "__s-farttr__" }),
    artGetCase("step-screenshot", { botId: "__s-fb1__", artifactId: "__s-fartss__" }),
    artGetCase("other-space-artifact", { botId: "__s-fb1__", artifactId: "__s-fartsp__" }),
    artGetCase("no-blob", { botId: "__s-fb1__", artifactId: "__s-fartnoblob__" }),
    artGetCase("empty-blob", { botId: "__s-fb1__", artifactId: "__s-fartzero__" }),
    artGetCase("sealed", { botId: "__s-fb1__", artifactId: "__s-fartsealed__" }),
    artGetCase("artifact-id-number", { botId: "__s-fb1__", artifactId: 5 }),
    artGetCase("artifact-id-empty", { botId: "__s-fb1__", artifactId: "" }),
    artGetCase("bot-id-empty", { botId: "", artifactId: "__s-fart1__" }),
    artGetCase("bot-id-number", { botId: 5, artifactId: "__s-fart1__" }),
    // threadTarget's ids are optional but not nullable.
    artGetCase("bot-null", { botId: null, artifactId: "__s-fart1__" }),
    artGetCase("group-null", { groupId: null, artifactId: "__s-fart3__" }),
    artGetCase("bot-null-with-group", { botId: null, groupId: "__s-fg1__", artifactId: "__s-fart3__" }),
    artGetCase("bot-with-group-null", { botId: "__s-fb1__", groupId: null, artifactId: "__s-fart1__" }),
    artGetCase("both-null", { botId: null, groupId: null, artifactId: "__s-fart1__" }),
    artGetCase("artifact-id-null-with-bot", { botId: "__s-fb1__", artifactId: null }),
    artGetCase("null-input", null),
    artGetCase("array-input", []),
    artGetCase("string-input", "x"),
    artGetCase("no-input", undefined),
    artGetCase("extra-keys", { botId: "__s-fb1__", artifactId: "__s-fart1__", more: 1 }),
    artGetCase("anonymous", { botId: "__s-fb1__", artifactId: "__s-fart1__" }, { anonymous: true }),

    // ---- artifacts.getById --------------------------------------------------
    artByIDCase("file", { artifactId: "__s-fart1__" }),
    artByIDCase("group-file", { artifactId: "__s-fart3__" }),
    artByIDCase("unknown", { artifactId: "nope" }),
    artByIDCase("trashed", { artifactId: "__s-farttr__" }),
    artByIDCase("step-screenshot", { artifactId: "__s-fartss__" }),
    artByIDCase("other-space", { artifactId: "__s-fartsp__" }, { space: 1 }),
    artByIDCase("other-space-from-here", { artifactId: "__s-fartsp__" }),
    artByIDCase("no-blob", { artifactId: "__s-fartnoblob__" }),
    artByIDCase("sealed", { artifactId: "__s-fartsealed__" }),
    artByIDCase("id-empty", { artifactId: "" }),
    artByIDCase("id-missing", {}),
    artByIDCase("id-null", { artifactId: null }),
    artByIDCase("no-input", undefined),
    artByIDCase("array-input", []),
    artByIDCase("anonymous", { artifactId: "__s-fart1__" }, { anonymous: true }),
  ];
}

export const laneNDriveInstant = ISO(0);
