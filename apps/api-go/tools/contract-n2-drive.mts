/**
 * Lane N2 cases: Space Drive writes — files.createFolder, renameFolder, moveFolder, trashFolder,
 * restoreFolder, deleteFolder, rename, update, move, trash, restore, deletePermanent, emptyTrash,
 * artifacts.create and artifacts.remove.
 *
 * Every case seeds the same Space (bots, groups, a folder tree with trashed, foreign and cyclic
 * branches, versioned files whose blobs sit in the shared data dir) and then compares the two
 * sides' answers, realtime signals and the complete folder, file and blob state afterwards
 * (laneN2State), so a cascade, a skipped updatedAt or a blob left behind is a failure.
 * `__s-<key>__` expands to `<userId>-<key>` (withIds).
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Case, Seeded, UploadInput } from "./contract.mts";

type System = any;

const BASE = Date.UTC(2026, 4, 1, 12, 0, 0, 0);
const at = (minutes: number) => new Date(BASE + minutes * 60_000);

/** A fresh id is a cuid; a seeded one carries the case's user id. Ordering must not depend on either. */
const CUID = /^c[0-9a-z]{24}$/;
const stableId = (value: unknown) => (typeof value === "string" && CUID.test(value) ? "<new>" : value);
const byKey = (rows: Array<Record<string, unknown>>) =>
  rows
    .map((row) => ({ ...row, id: stableId(row.id), rootArtifactId: stableId(row.rootArtifactId) }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

export function laneN2DriveState(system: System, dataDir: string) {
  return async (seeded: Seeded) => {
    const folders = await system.fileFolder.findMany({ where: { spaceId: { in: seeded.spaces } } });
    const artifacts = await system.artifact.findMany({ where: { spaceId: { in: seeded.spaces } } });
    const blobs: Record<string, unknown[]> = {};
    for (const spaceId of seeded.spaces) {
      const dir = join(dataDir, "artifacts", spaceId);
      const names = await readdir(dir).catch(() => [] as string[]);
      const entries = [];
      for (const name of names.sort()) {
        const bytes = await readFile(join(dir, name));
        const sealed = bytes.subarray(0, 4).toString("latin1") === "RKZA";
        entries.push(
          name.startsWith("nblob-")
            ? { name, size: bytes.length, sha: createHash("sha256").update(bytes).digest("hex") }
            : { name: "<new>", size: bytes.length, sealed, sha: sealed ? null : createHash("sha256").update(bytes).digest("hex") },
        );
      }
      blobs[spaceId] = entries.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    return {
      n2Folders: byKey(folders),
      n2Artifacts: byKey(artifacts.map((row: any) => ({ ...row, storageKey: row.storageKey.startsWith("nblob-") ? row.storageKey : "<new>" }))),
      n2Blobs: blobs,
    };
  };
}

export function laneN2DriveCases(system: System, dataDir: string): Case[] {
  const id = (seeded: Seeded, key: string) => `${seeded.userId}-${key}`;
  const space = (seeded: Seeded, index: 0 | 1 | 2) => seeded.spaces[index];

  const bot = (seeded: Seeded, key: string, spaceIndex: 0 | 1 | 2 = 0, extra = {}) =>
    system.bot.create({
      data: { id: id(seeded, key), spaceId: space(seeded, spaceIndex), userId: seeded.userId, name: key, color: "blue", ...extra },
    });

  const group = async (seeded: Seeded, key: string, members: Array<[string, number]>, extra = {}) => {
    const created = await system.chatGroup.create({
      data: { id: id(seeded, key), spaceId: space(seeded, 0), userId: seeded.userId, name: `Group ${key}`, ...extra },
    });
    for (const [botKey, minute] of members) {
      await system.chatGroupMember.create({
        data: { id: `${created.id}-${botKey}`, groupId: created.id, botId: id(seeded, botKey), createdAt: at(minute) },
      });
    }
    return created;
  };

  // Rows are buffered and written by flush(), a statement per table: a case seeds some seventy
  // rows twice, and one round trip each is most of what a case costs.
  const pendingFolders: Array<Record<string, unknown>> = [];
  const pendingFiles: Array<Record<string, unknown>> = [];
  const pendingBlobs: Array<Promise<void>> = [];
  const flush = async () => {
    if (pendingFolders.length) await system.fileFolder.createMany({ data: pendingFolders.splice(0) });
    if (pendingFiles.length) await system.artifact.createMany({ data: pendingFiles.splice(0) });
    await Promise.all(pendingBlobs.splice(0));
  };

  const folder = async (seeded: Seeded, key: string, name: string, extra: Record<string, unknown> = {}, spaceIndex: 0 | 1 | 2 = 0) => {
    pendingFolders.push({
      id: id(seeded, key),
      spaceId: space(seeded, spaceIndex),
      createdByUserId: seeded.userId,
      name,
      createdAt: at(0),
      updatedAt: at(0),
      ...extra,
    });
  };

  const writeBlob = async (spaceId: string, key: string, bytes: Uint8Array) => {
    await mkdir(join(dataDir, "artifacts", spaceId), { recursive: true });
    await writeFile(join(dataDir, "artifacts", spaceId, key), bytes);
  };

  /** A file row with a blob of its own in the shared data dir. */
  const file = async (seeded: Seeded, key: string, extra: Record<string, unknown> = {}, spaceIndex: 0 | 1 | 2 = 0) => {
    const spaceId = space(seeded, spaceIndex);
    pendingFiles.push({
      id: id(seeded, key),
      spaceId,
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
    });
    pendingBlobs.push(writeBlob(spaceId, `nblob-${key}`, Buffer.from(`blob ${key}`)));
  };

  /** A folder chain of `length` levels under no parent: <prefix>1 .. <prefix><length>. */
  const chain = async (seeded: Seeded, prefix: string, length: number, spaceIndex: 0 | 1 | 2 = 0) => {
    for (let level = 1; level <= length; level += 1) {
      await folder(
        seeded,
        `${prefix}${level}`,
        `${prefix} ${level}`,
        level > 1 ? { parentId: id(seeded, `${prefix}${level - 1}`) } : {},
        spaceIndex,
      );
    }
  };

  const seedDrive = async (seeded: Seeded) => {
    const s1 = 1 as const;
    await bot(seeded, "fb1");
    await bot(seeded, "fb2");
    await bot(seeded, "fbar", 0, { archivedAt: at(0) });
    await bot(seeded, "fbx", s1);
    await bot(seeded, "fbx2", s1);
    await group(seeded, "fg1", [["fb1", 0], ["fb2", 0]]);
    // Members in reverse key order: the first by createdAt is fb2.
    await group(seeded, "fg2", [["fb1", 5], ["fb2", 1]]);
    await group(seeded, "fg1s", [["fb1", 0]]);
    await group(seeded, "fgar", [["fb1", 0], ["fb2", 0]], { archivedAt: at(0) });
    await system.chatGroup.create({
      data: { id: id(seeded, "fgx"), spaceId: space(seeded, s1), userId: seeded.userId, name: "Group fgx" },
    });
    for (const key of ["fbx", "fbx2"])
      await system.chatGroupMember.create({
        data: { id: `${id(seeded, "fgx")}-${key}`, groupId: id(seeded, "fgx"), botId: id(seeded, key) },
      });

    await folder(seeded, "fa", "Alpha");
    await folder(seeded, "fb", "Beta");
    await folder(seeded, "fa1", "Child", { parentId: id(seeded, "fa") });
    await folder(seeded, "fa2", "Child two", { parentId: id(seeded, "fa") });
    await folder(seeded, "fa1x", "Grand", { parentId: id(seeded, "fa1") });
    await folder(seeded, "fa1y", "Great", { parentId: id(seeded, "fa1x") });
    await folder(seeded, "fz", "Zeta");
    await folder(seeded, "fz1", "Dup", { parentId: id(seeded, "fz") });
    await folder(seeded, "fz2", "dup2", { parentId: id(seeded, "fz") });
    await folder(seeded, "fbot", "fb1 files", { botId: id(seeded, "fb1") });
    // Trashed: a root, its trashed child, a child of an active folder, one under a trashed parent
    // and one whose parent lives in another Space.
    await folder(seeded, "ftr", "Trashed", { trashedAt: at(1) });
    await folder(seeded, "ftrc", "Trashed child", { parentId: id(seeded, "ftr"), trashedAt: at(1) });
    await folder(seeded, "ftra", "Under alpha", { parentId: id(seeded, "fa"), trashedAt: at(1) });
    await folder(seeded, "ftrd", "Alpha", { trashedAt: at(1) });
    // Trashed twins that may only coexist while trashed.
    await folder(seeded, "ftre", "Twins", { trashedAt: at(1) });
    await folder(seeded, "ftre1", "Twin", { parentId: id(seeded, "ftre"), trashedAt: at(1) });
    await folder(seeded, "ftre2", "twin", { parentId: id(seeded, "ftre"), trashedAt: at(1) });
    await folder(seeded, "fx", "Elsewhere", {}, s1);
    await folder(seeded, "fxc", "Elsewhere child", { parentId: id(seeded, "fx") }, s1);
    await folder(seeded, "fxt", "Foreign parent", { parentId: id(seeded, "fx"), trashedAt: at(1) }, 0);
    await folder(seeded, "fc1", "Cycle A");
    await folder(seeded, "fc2", "Cycle B", { parentId: id(seeded, "fc1") });
    await flush();
    await system.fileFolder.update({ where: { id: id(seeded, "fc1") }, data: { parentId: id(seeded, "fc2"), updatedAt: at(0) } });

    await file(seeded, "f1", { name: "a.txt", updatedAt: at(10) });
    await file(seeded, "f2", { name: "b.txt", folderId: id(seeded, "fa"), updatedAt: at(20) });
    await file(seeded, "f3", { name: "c.txt", folderId: id(seeded, "fa1"), updatedAt: at(5) });
    await file(seeded, "f4", { name: "d.txt", folderId: id(seeded, "fa1x"), updatedAt: at(5) });
    await file(seeded, "f5", { name: "e.txt", folderId: id(seeded, "fa1y"), trashedAt: at(1), updatedAt: at(5) });
    await file(seeded, "fr1", { name: "report.md", updatedAt: at(30), createdAt: at(30), slug: "report" });
    await file(seeded, "fr2", { name: "report.md", version: 2, rootArtifactId: id(seeded, "fr1"), createdAt: at(25), updatedAt: at(25), slug: "report" });
    await file(seeded, "fr3", { name: "report.md", version: 3, rootArtifactId: id(seeded, "fr1"), runId: "run-r", createdAt: at(6), updatedAt: at(6), slug: "report" });
    await file(seeded, "fhi", { name: "high.txt", version: 3, updatedAt: at(4) });
    await file(seeded, "fdesc", { name: "desc.txt", description: "Quarterly", slug: "quarterly", updatedAt: at(11) });
    await file(seeded, "fother", { name: "report.md", updatedAt: at(12) });
    // A family trashed as a whole, and one with only its root trashed.
    await file(seeded, "ft1", { name: "t.txt", folderId: id(seeded, "fa"), trashedAt: at(1), updatedAt: at(1) });
    await file(seeded, "ft2", { name: "t2.txt", folderId: id(seeded, "ftr"), trashedAt: at(1), updatedAt: at(1) });
    await file(seeded, "ft3", { name: "t3.txt", folderId: id(seeded, "fxt"), trashedAt: at(1), updatedAt: at(1) });
    await file(seeded, "ft4", { name: "t4.txt", trashedAt: at(1), updatedAt: at(1) });
    await file(seeded, "ftv1", { name: "tv.txt", trashedAt: at(1), updatedAt: at(1) });
    await file(seeded, "ftv2", { name: "tv.txt", version: 2, rootArtifactId: id(seeded, "ftv1"), updatedAt: at(2) });
    await file(seeded, "fbotfile", { name: "bot.txt", botId: id(seeded, "fb1"), updatedAt: at(15) });
    await file(seeded, "fgrp", { name: "group.txt", groupId: id(seeded, "fg1"), updatedAt: at(15) });
    await file(seeded, "fss", { name: "shot.png", mimeType: "image/png;profile=step-screenshot", botId: id(seeded, "fb1"), updatedAt: at(2) });
    await file(seeded, "fss2", { name: "shot.png", mimeType: "image/png;profile=step-screenshot", botId: id(seeded, "fb1"), version: 2, rootArtifactId: id(seeded, "fss"), updatedAt: at(2) });
    await file(seeded, "fapp", { name: "app.html", mimeType: "text/html;profile=mcp-app", botId: id(seeded, "fb1"), updatedAt: at(3) });
    await file(seeded, "fnoblob", { name: "noblob.txt", storageKey: "nblob-missing", updatedAt: at(3) });
    await file(seeded, "fx1", { name: "elsewhere.txt", folderId: id(seeded, "fx"), updatedAt: at(1) }, s1);
    await file(seeded, "fx2", { name: "elsewhere2.txt", updatedAt: at(1) }, s1);
    await file(seeded, "fx3", { name: "trashed-elsewhere.txt", trashedAt: at(1), updatedAt: at(1) }, s1);

    // Chat artifacts: a bot's file with versions, a group's, and one a nonce made.
    await file(seeded, "am1", { name: "Notes.txt", botId: id(seeded, "fb1"), updatedAt: at(40), createdAt: at(40), slug: "notes" });
    await file(seeded, "am2", { name: "Notes.txt", botId: id(seeded, "fb1"), version: 2, rootArtifactId: id(seeded, "am1"), updatedAt: at(41), createdAt: at(41), slug: "notes" });
    await file(seeded, "am3", { name: "Notes.txt", botId: id(seeded, "fb1"), version: 3, rootArtifactId: id(seeded, "am1"), updatedAt: at(42), createdAt: at(42), slug: "notes" });
    await file(seeded, "ag1", { name: "Group.txt", botId: id(seeded, "fb2"), groupId: id(seeded, "fg1"), updatedAt: at(40), createdAt: at(40), slug: "group" });
    await file(seeded, "an1", { name: "Nonce.txt", botId: id(seeded, "fb1"), clientNonce: "nonce-1", updatedAt: at(40), createdAt: at(40), slug: "nonce" });
    await file(seeded, "an2", { name: "GroupNonce.txt", botId: id(seeded, "fb2"), groupId: id(seeded, "fg1"), clientNonce: "nonce-g", updatedAt: at(40), createdAt: at(40), slug: "groupnonce" });
    await file(seeded, "atr", { name: "Trashed.txt", botId: id(seeded, "fb1"), trashedAt: at(1), updatedAt: at(40), createdAt: at(40) });
    await file(seeded, "ast", { name: "Standalone.txt", botId: id(seeded, "fb1"), standalone: true, updatedAt: at(40), createdAt: at(40) });
    await file(seeded, "ahid", { name: "Hidden.txt", botId: id(seeded, "fb1"), mimeType: "text/html;profile=mcp-app", updatedAt: at(40), createdAt: at(40) });
    await file(seeded, "awild", { name: "50%_off.txt", botId: id(seeded, "fb1"), updatedAt: at(40), createdAt: at(40) });
    await file(seeded, "abc", { name: "abc.txt", botId: id(seeded, "fb1"), updatedAt: at(40), createdAt: at(40) });
    await file(seeded, "aother", { name: "Notes.txt", botId: id(seeded, "fb2"), updatedAt: at(40), createdAt: at(40) });
    await flush();
  };

  const withSeed = (more?: (seeded: Seeded) => Promise<unknown>) => async (seeded: Seeded) => {
    // The first side's new blobs would otherwise still be there when the second side runs.
    for (const spaceId of seeded.spaces) await rm(join(dataDir, "artifacts", spaceId), { recursive: true, force: true });
    await seedDrive(seeded);
    if (more) await more(seeded);
    await flush();
  };

  const make =
    (procedure: string, short: string) =>
    (name: string, input: unknown, extra: Partial<Case> = {}): Case => {
      const { seed: more, ...rest } = extra;
      return {
        name: `n2-drive-${short}-${name}`,
        procedure,
        input,
        // Nothing here publishes late: the harness waits for a quiet period after this anyway.
        settleMs: 150,
        seed: withSeed(more as ((seeded: Seeded) => Promise<unknown>) | undefined),
        ...rest,
      };
    };

  const createFolder = make("files.createFolder", "cf");
  const renameFolder = make("files.renameFolder", "rf");
  const moveFolder = make("files.moveFolder", "mf");
  const trashFolder = make("files.trashFolder", "tf");
  const restoreFolder = make("files.restoreFolder", "xf");
  const deleteFolder = make("files.deleteFolder", "df");
  const rename = make("files.rename", "rn");
  const update = make("files.update", "up");
  const move = make("files.move", "mv");
  const trash = make("files.trash", "tr");
  const restore = make("files.restore", "rs");
  const deletePermanent = make("files.deletePermanent", "dp");
  const emptyTrash = make("files.emptyTrash", "et");
  const artCreate = make("artifacts.create", "ac");
  const artRemove = make("artifacts.remove", "ar");
  /** `POST /api/v1/files`, the live Go upload handler: the same request to the TypeScript route. */
  const upload = (name: string, input: UploadInput, extra: Partial<Case> = {}): Case => ({
    ...make("files.upload", "uf")(name, input, extra),
    http: true,
    declines: false,
  });
  const form = (filename: string | undefined, content = "hello", more: Partial<NonNullable<UploadInput["multipart"]>> = {}): UploadInput => ({
    multipart: { filename, contentType: "text/plain", content, ...more },
  });

  /** What the two folder-name schemas and the file-name schema do with the same awkward values. */
  const nameVariants: Array<[string, unknown]> = [
    ["empty", ""],
    ["blank", "   "],
    ["slash", "a/b"],
    ["backslash", "a\\b"],
    ["control", "a\u0001b"],
    ["delete-char", "a\u007fb"],
    ["tab-inside", "a\tb"],
    ["dot", "."],
    ["dotdot", ".."],
    ["dot-padded", "  ..  "],
    ["dots-three", "..."],
    ["max", "x".repeat(255)],
    ["over-max", "x".repeat(256)],
    ["emoji-max", "😀".repeat(127)],
    ["emoji-over", "😀".repeat(128)],
    ["padded", "  New name  "],
    ["nbsp-trim", "\u00a0New\u00a0"],
    ["bom-trim", "\ufeffNew\ufeff"],
    ["nel-kept", "\u0085New\u0085"],
    ["ideographic-trim", "\u3000New\u3000"],
    ["unicode", "Ünï cödé 日本語"],
    ["lone-surrogate", "a\ud800b"],
    ["number", 5],
    ["null", null],
    ["array", ["x"]],
    ["object", { a: 1 }],
    ["boolean", true],
  ];

  /** What `Id` does with each shape of value, for each procedure's id key. */
  const idVariants: Array<[string, unknown]> = [
    ["empty", ""],
    ["number", 5],
    ["null", null],
    ["array", []],
    ["object", {}],
    ["boolean", false],
  ];

  const shapeCases = (
    maker: ReturnType<typeof make>,
    valid: Record<string, unknown>,
    idKeys: string[],
  ): Case[] => {
    const out: Case[] = [
      maker("null-input", null),
      maker("array-input", []),
      maker("string-input", "x"),
      maker("no-input", undefined),
      maker("empty-input", {}),
      maker("extra-keys", { ...valid, more: 1 }),
      maker("anonymous", valid, { anonymous: true }),
      maker("other-space", valid, { space: 1 }),
    ];
    for (const key of idKeys) {
      out.push(maker(`${key}-missing`, { ...valid, [key]: undefined }));
      for (const [label, value] of idVariants) out.push(maker(`${key}-${label}`, { ...valid, [key]: value }));
      out.push(maker(`${key}-unknown`, { ...valid, [key]: "nope" }));
      out.push(maker(`${key}-padded`, { ...valid, [key]: ` ${String(valid[key])} ` }));
      out.push(maker(`${key}-long`, { ...valid, [key]: "x".repeat(200) }));
    }
    return out;
  };

  const tall21 = async (seeded: Seeded) => {
    await chain(seeded, "d", 21);
  };
  const tooTall = async (seeded: Seeded) => {
    await chain(seeded, "d", 20);
    // A four-level subtree of its own (t1 .. t4) and a trashed tail that must not count.
    await chain(seeded, "t", 4);
    await folder(seeded, "tt5", "t tail", { parentId: id(seeded, "t4"), trashedAt: at(1) });
    await folder(seeded, "tt6", "t tail deeper", { parentId: id(seeded, "tt5"), trashedAt: at(1) });
  };

  const cases: Case[] = [
    // ---- files.createFolder -----------------------------------------------------------
    createFolder("root", { name: "New" }),
    createFolder("root-null-parent", { parentId: null, name: "New" }),
    createFolder("under-parent", { parentId: "__s-fa__", name: "New" }),
    createFolder("parent-padded", { parentId: " __s-fa__ ", name: "New" }),
    createFolder("parent-blank-is-root", { parentId: " ", name: "New" }),
    createFolder("parent-nbsp-is-root", { parentId: "\u00a0", name: "New" }),
    createFolder("parent-empty", { parentId: "", name: "New" }),
    createFolder("parent-number", { parentId: 5, name: "New" }),
    createFolder("parent-missing", { parentId: "nope", name: "New" }),
    createFolder("parent-trashed", { parentId: "__s-ftr__", name: "New" }),
    createFolder("parent-other-space", { parentId: "__s-fx__", name: "New" }),
    createFolder("parent-under-trashed", { parentId: "__s-ftrc__", name: "New" }),
    createFolder("parent-cycle", { parentId: "__s-fc1__", name: "New" }),
    createFolder("conflict", { parentId: null, name: "Alpha" }),
    createFolder("conflict-case", { name: "ALPHA" }),
    createFolder("conflict-padded", { name: "  Alpha  " }),
    createFolder("conflict-sibling", { parentId: "__s-fa__", name: "child" }),
    createFolder("conflict-ok-trashed-twin", { name: "Trashed" }),
    createFolder("same-name-other-parent", { parentId: "__s-fb__", name: "Child" }),
    createFolder("turkish-case", { name: "İstanbul" }),
    createFolder("depth-limit", { parentId: "__s-d20__", name: "Too deep" }, { seed: tooTall as never }),
    createFolder("depth-last-level", { parentId: "__s-d19__", name: "Last" }, { seed: tooTall as never }),
    createFolder("depth-ok", { parentId: "__s-d3__", name: "Ok" }, { seed: tooTall as never }),
    ...nameVariants.map(([label, value]) => createFolder(`name-${label}`, { name: value })),
    createFolder("name-missing", { parentId: null }),
    createFolder("name-undefined", { name: undefined }),
    ...shapeCases(createFolder, { parentId: "__s-fa__", name: "New" }, []),

    // ---- files.renameFolder -----------------------------------------------------------
    renameFolder("ok", { folderId: "__s-fa1__", name: "Renamed" }),
    renameFolder("padded-name", { folderId: "__s-fa1__", name: "  Renamed  " }),
    renameFolder("same-name", { folderId: "__s-fa1__", name: "Child" }),
    renameFolder("case-only", { folderId: "__s-fa1__", name: "CHILD" }),
    renameFolder("conflict", { folderId: "__s-fa1__", name: "Child two" }),
    renameFolder("conflict-case", { folderId: "__s-fz2__", name: "DUP" }),
    renameFolder("conflict-root", { folderId: "__s-fb__", name: "alpha" }),
    renameFolder("trashed", { folderId: "__s-ftr__", name: "Renamed" }),
    renameFolder("other-space", { folderId: "__s-fx__", name: "Renamed" }),
    renameFolder("bot-folder", { folderId: "__s-fbot__", name: "Renamed" }),
    ...nameVariants.map(([label, value]) => renameFolder(`name-${label}`, { folderId: "__s-fa1__", name: value })),
    renameFolder("name-missing", { folderId: "__s-fa1__" }),
    ...shapeCases(renameFolder, { folderId: "__s-fa1__", name: "Renamed" }, ["folderId"]),

    // ---- files.moveFolder -------------------------------------------------------------
    moveFolder("to-root", { folderId: "__s-fa1__", parentId: null }),
    moveFolder("to-folder", { folderId: "__s-fa1__", parentId: "__s-fb__" }),
    moveFolder("to-folder-padded", { folderId: "__s-fa1__", parentId: " __s-fb__ " }),
    moveFolder("to-blank-is-root", { folderId: "__s-fa1__", parentId: " " }),
    moveFolder("parent-missing-key", { folderId: "__s-fa1__" }),
    moveFolder("parent-undefined", { folderId: "__s-fa1__", parentId: undefined }),
    moveFolder("parent-empty", { folderId: "__s-fa1__", parentId: "" }),
    moveFolder("parent-number", { folderId: "__s-fa1__", parentId: 5 }),
    moveFolder("into-itself", { folderId: "__s-fa1__", parentId: "__s-fa1__" }),
    moveFolder("into-itself-padded", { folderId: "__s-fa1__", parentId: " __s-fa1__ " }),
    moveFolder("into-itself-unknown", { folderId: "nope", parentId: "nope" }),
    moveFolder("into-child", { folderId: "__s-fa__", parentId: "__s-fa1__" }),
    moveFolder("into-grandchild", { folderId: "__s-fa__", parentId: "__s-fa1y__" }),
    moveFolder("to-current-parent", { folderId: "__s-fa1__", parentId: "__s-fa__" }),
    moveFolder("conflict", { folderId: "__s-fa1__", parentId: "__s-fz__" }, {
      seed: (async (seeded: Seeded) => {
        await folder(seeded, "fzc", "child", { parentId: id(seeded, "fz") });
      }) as never,
    }),
    moveFolder("conflict-root", { folderId: "__s-fa1__", parentId: null }, {
      seed: (async (seeded: Seeded) => {
        await folder(seeded, "fcr", "CHILD");
      }) as never,
    }),
    moveFolder("folder-missing", { folderId: "nope", parentId: "__s-fb__" }),
    moveFolder("folder-trashed", { folderId: "__s-ftr__", parentId: "__s-fb__" }),
    moveFolder("folder-other-space", { folderId: "__s-fx__", parentId: "__s-fb__" }),
    moveFolder("parent-other-space", { folderId: "__s-fa1__", parentId: "__s-fx__" }),
    moveFolder("parent-trashed", { folderId: "__s-fa1__", parentId: "__s-ftr__" }),
    moveFolder("parent-missing", { folderId: "__s-fa1__", parentId: "nope" }),
    moveFolder("parent-cycle", { folderId: "__s-fa1__", parentId: "__s-fc1__" }),
    moveFolder("trashed-folder-to-root-denied", { folderId: "__s-ftrc__", parentId: null }),
    moveFolder("depth-limit", { folderId: "__s-t1__", parentId: "__s-d17__" }, { seed: tooTall as never }),
    moveFolder("depth-exact", { folderId: "__s-t1__", parentId: "__s-d16__" }, { seed: tooTall as never }),
    moveFolder("depth-trashed-tail-ignored", { folderId: "__s-t3__", parentId: "__s-d18__" }, { seed: tooTall as never }),
    moveFolder("depth-tall-to-root", { folderId: "__s-d1__", parentId: null }, { seed: tooTall as never }),
    moveFolder("depth-tall-into-shallow", { folderId: "__s-d3__", parentId: "__s-t4__" }, { seed: tooTall as never }),
    // folders.ts:152-163 checks the nesting limit for a move to the root too: a 21-level subtree
    // cannot be built through the API, but a restore or another writer can leave one.
    moveFolder("depth-tall21-to-root", { folderId: "__s-d1__", parentId: null }, { seed: tall21 as never }),
    moveFolder("depth-tall21-to-blank-root", { folderId: "__s-d1__", parentId: "  " }, { seed: tall21 as never }),
    moveFolder("depth-tall21-subtree-to-root", { folderId: "__s-d2__", parentId: null }, { seed: tall21 as never }),
    moveFolder("bot-folder", { folderId: "__s-fbot__", parentId: "__s-fb__" }),
    ...shapeCases(moveFolder, { folderId: "__s-fa1__", parentId: "__s-fb__" }, ["folderId"]),

    // ---- files.trashFolder ------------------------------------------------------------
    trashFolder("leaf", { folderId: "__s-fa2__" }),
    trashFolder("with-subtree", { folderId: "__s-fa__" }),
    trashFolder("middle", { folderId: "__s-fa1__" }),
    trashFolder("already-trashed", { folderId: "__s-ftr__" }),
    trashFolder("already-trashed-keeps-time", { folderId: "__s-fa__" }, {
      seed: (async (seeded: Seeded) => {
        await system.fileFolder.update({ where: { id: id(seeded, "fa1x") }, data: { trashedAt: at(3), updatedAt: at(3) } });
        await system.artifact.update({ where: { id: id(seeded, "f4") }, data: { trashedAt: at(3), updatedAt: at(3) } });
      }) as never,
    }),
    trashFolder("other-space", { folderId: "__s-fx__" }),
    trashFolder("cycle", { folderId: "__s-fc1__" }),
    trashFolder("bot-folder", { folderId: "__s-fbot__" }),
    trashFolder("padded-id", { folderId: " __s-fa__ " }),
    ...shapeCases(trashFolder, { folderId: "__s-fa__" }, ["folderId"]),

    // ---- files.restoreFolder ----------------------------------------------------------
    restoreFolder("root", { folderId: "__s-ftr__" }),
    restoreFolder("under-active-parent", { folderId: "__s-ftra__" }),
    restoreFolder("parent-trashed-to-root", { folderId: "__s-ftrc__" }),
    restoreFolder("parent-other-space-to-root", { folderId: "__s-fxt__" }),
    restoreFolder("parent-missing-to-root", { folderId: "__s-fa1__" }, {
      seed: (async (seeded: Seeded) => {
        await system.fileFolder.update({ where: { id: id(seeded, "fa1") }, data: { trashedAt: at(2), updatedAt: at(2) } });
        await system.fileFolder.update({ where: { id: id(seeded, "fa") }, data: { trashedAt: at(2), updatedAt: at(2) } });
      }) as never,
    }),
    restoreFolder("already-active", { folderId: "__s-fa1__" }),
    restoreFolder("with-subtree", { folderId: "__s-fa__" }, {
      seed: (async (seeded: Seeded) => {
        for (const key of ["fa", "fa1", "fa1x", "fa1y"])
          await system.fileFolder.update({ where: { id: id(seeded, key) }, data: { trashedAt: at(2), updatedAt: at(2) } });
        await system.artifact.updateMany({ where: { folderId: { in: ["fa", "fa1", "fa1x", "fa1y"].map((key) => id(seeded, key)) } }, data: { trashedAt: at(2), updatedAt: at(2) } });
      }) as never,
    }),
    restoreFolder("conflict", { folderId: "__s-ftrd__" }),
    restoreFolder("conflict-case", { folderId: "__s-ftrd__" }, {
      seed: (async (seeded: Seeded) => {
        await system.fileFolder.update({ where: { id: id(seeded, "fa") }, data: { name: "ALPHA", updatedAt: at(0) } });
      }) as never,
    }),
    // The root is restored, then the descendants clash: the call fails with the root already back.
    restoreFolder("descendant-conflict", { folderId: "__s-ftre__" }),
    restoreFolder("other-space", { folderId: "__s-fx__" }),
    restoreFolder("trashed-folder-with-files", { folderId: "__s-ftr__" }),
    ...shapeCases(restoreFolder, { folderId: "__s-ftr__" }, ["folderId"]),

    // ---- files.deleteFolder -----------------------------------------------------------
    deleteFolder("leaf", { folderId: "__s-fa2__" }),
    deleteFolder("with-subtree", { folderId: "__s-fa__" }),
    deleteFolder("trashed", { folderId: "__s-ftr__" }),
    deleteFolder("active-with-trashed-files", { folderId: "__s-fa1y__" }),
    deleteFolder("with-versions", { folderId: "__s-fb__" }, {
      seed: (async (seeded: Seeded) => {
        await file(seeded, "dv1", { name: "v.txt", folderId: id(seeded, "fb") });
        await file(seeded, "dv2", { name: "v.txt", version: 2, rootArtifactId: id(seeded, "dv1"), folderId: id(seeded, "fb") });
      }) as never,
    }),
    deleteFolder("missing-blob", { folderId: "__s-fb__" }, {
      seed: (async (seeded: Seeded) => {
        await file(seeded, "dnb", { name: "nb.txt", folderId: id(seeded, "fb"), storageKey: "nblob-gone" });
      }) as never,
    }),
    deleteFolder("other-space", { folderId: "__s-fx__" }),
    deleteFolder("cycle", { folderId: "__s-fc1__" }),
    deleteFolder("bot-folder", { folderId: "__s-fbot__" }),
    ...shapeCases(deleteFolder, { folderId: "__s-fa__" }, ["folderId"]),

    // ---- files.rename -----------------------------------------------------------------
    rename("ok", { fileId: "__s-f1__", name: "renamed.txt" }),
    rename("family-from-root", { fileId: "__s-fr1__", name: "renamed.md" }),
    rename("family-from-version", { fileId: "__s-fr2__", name: "renamed.md" }),
    rename("family-from-latest", { fileId: "__s-fr3__", name: "renamed.md" }),
    rename("trashed-family", { fileId: "__s-ftv2__", name: "renamed.txt" }),
    rename("trashed", { fileId: "__s-ft1__", name: "renamed.txt" }),
    rename("same-name", { fileId: "__s-f1__", name: "a.txt" }),
    rename("name-taken-by-other", { fileId: "__s-f1__", name: "report.md" }),
    rename("padded", { fileId: "__s-f1__", name: "  spaced.txt  " }),
    rename("other-space", { fileId: "__s-fx1__", name: "renamed.txt" }),
    rename("screenshot", { fileId: "__s-fss__", name: "renamed.png" }),
    rename("in-folder", { fileId: "__s-f2__", name: "renamed.txt" }),
    ...nameVariants.map(([label, value]) => rename(`name-${label}`, { fileId: "__s-f1__", name: value })),
    rename("name-missing", { fileId: "__s-f1__" }),
    ...shapeCases(rename, { fileId: "__s-f1__", name: "renamed.txt" }, ["fileId"]),

    // ---- files.update -----------------------------------------------------------------
    update("name", { fileId: "__s-f1__", name: "renamed.txt" }),
    update("name-family", { fileId: "__s-fr2__", name: "renamed.md" }),
    update("description", { fileId: "__s-f1__", description: "  A description  " }),
    update("description-null", { fileId: "__s-fdesc__", description: null }),
    update("description-empty", { fileId: "__s-fdesc__", description: "" }),
    update("description-blank", { fileId: "__s-fdesc__", description: "   " }),
    update("description-max", { fileId: "__s-f1__", description: "x".repeat(280) }),
    update("description-over", { fileId: "__s-f1__", description: "x".repeat(281) }),
    update("description-padded-max", { fileId: "__s-f1__", description: ` ${"x".repeat(280)} ` }),
    update("description-emoji-max", { fileId: "__s-f1__", description: "😀".repeat(140) }),
    update("description-emoji-over", { fileId: "__s-f1__", description: "😀".repeat(141) }),
    update("description-number", { fileId: "__s-f1__", description: 5 }),
    update("description-array", { fileId: "__s-f1__", description: [] }),
    update("description-family", { fileId: "__s-fr3__", description: "family" }),
    update("slug", { fileId: "__s-f1__", slug: "new-slug" }),
    update("slug-padded", { fileId: "__s-f1__", slug: "  new-slug  " }),
    update("slug-null", { fileId: "__s-fdesc__", slug: null }),
    update("slug-empty", { fileId: "__s-f1__", slug: "" }),
    update("slug-blank", { fileId: "__s-f1__", slug: "   " }),
    update("slug-upper", { fileId: "__s-f1__", slug: "Bad-Slug" }),
    update("slug-space", { fileId: "__s-f1__", slug: "bad slug" }),
    update("slug-double-dash", { fileId: "__s-f1__", slug: "a--b" }),
    update("slug-leading-dash", { fileId: "__s-f1__", slug: "-a" }),
    update("slug-trailing-dash", { fileId: "__s-f1__", slug: "a-" }),
    update("slug-digits", { fileId: "__s-f1__", slug: "123" }),
    update("slug-single", { fileId: "__s-f1__", slug: "a" }),
    update("slug-max", { fileId: "__s-f1__", slug: "a".repeat(120) }),
    update("slug-over", { fileId: "__s-f1__", slug: "a".repeat(121) }),
    update("slug-over-and-bad", { fileId: "__s-f1__", slug: `${"A".repeat(121)}` }),
    update("slug-unicode", { fileId: "__s-f1__", slug: "é" }),
    update("slug-newline", { fileId: "__s-f1__", slug: "a\nb" }),
    update("slug-number", { fileId: "__s-f1__", slug: 5 }),
    update("slug-family", { fileId: "__s-fr2__", slug: "family-slug" }),
    update("all-fields", { fileId: "__s-fr2__", name: "all.md", description: "d", slug: "all" }),
    update("no-fields", { fileId: "__s-f1__" }),
    update("no-fields-family", { fileId: "__s-fr2__" }),
    update("only-undefined", { fileId: "__s-f1__", name: undefined, description: undefined, slug: undefined }),
    update("name-null", { fileId: "__s-f1__", name: null }),
    update("trashed", { fileId: "__s-ft1__", name: "x.txt" }),
    update("trashed-no-fields", { fileId: "__s-ft1__" }),
    update("trashed-root-active-version", { fileId: "__s-ftv2__", name: "x.txt" }),
    update("other-space", { fileId: "__s-fx1__", name: "x.txt" }),
    update("invalid-everything", { fileId: "", name: "a/b", description: 5, slug: "Bad Slug" }),
    update("invalid-and-missing-file", { fileId: "nope", name: "a/b" }),
    ...nameVariants.map(([label, value]) => update(`name-${label}`, { fileId: "__s-f1__", name: value })),
    ...shapeCases(update, { fileId: "__s-f1__", name: "renamed.txt" }, ["fileId"]),

    // ---- files.move -------------------------------------------------------------------
    move("to-folder", { fileId: "__s-f1__", folderId: "__s-fa__" }),
    move("to-folder-padded", { fileId: "__s-f1__", folderId: " __s-fa__ " }),
    move("to-root", { fileId: "__s-f2__", folderId: null }),
    move("to-blank-is-root", { fileId: "__s-f2__", folderId: " " }),
    move("folder-missing-key", { fileId: "__s-f2__" }),
    move("folder-undefined", { fileId: "__s-f2__", folderId: undefined }),
    move("folder-empty", { fileId: "__s-f2__", folderId: "" }),
    move("folder-number", { fileId: "__s-f2__", folderId: 5 }),
    move("same-folder", { fileId: "__s-f2__", folderId: "__s-fa__" }),
    move("family-from-version", { fileId: "__s-fr2__", folderId: "__s-fa__" }),
    move("family-from-root", { fileId: "__s-fr1__", folderId: "__s-fb__" }),
    move("folder-unknown", { fileId: "__s-f1__", folderId: "nope" }),
    move("folder-trashed", { fileId: "__s-f1__", folderId: "__s-ftr__" }),
    move("folder-other-space", { fileId: "__s-f1__", folderId: "__s-fx__" }),
    move("folder-cycle", { fileId: "__s-f1__", folderId: "__s-fc1__" }),
    move("trashed-file", { fileId: "__s-ft1__", folderId: "__s-fb__" }),
    move("trashed-file-bad-folder", { fileId: "__s-ft1__", folderId: "nope" }),
    move("trashed-root-active-version", { fileId: "__s-ftv2__", folderId: "__s-fb__" }),
    move("file-unknown", { fileId: "nope", folderId: "__s-fb__" }),
    move("file-unknown-bad-folder", { fileId: "nope", folderId: "nope" }),
    move("other-space-file", { fileId: "__s-fx1__", folderId: "__s-fb__" }),
    ...shapeCases(move, { fileId: "__s-f1__", folderId: "__s-fa__" }, ["fileId"]),

    // ---- files.trash ------------------------------------------------------------------
    trash("ok", { fileId: "__s-f1__" }),
    trash("in-folder", { fileId: "__s-f2__" }),
    trash("family-from-version", { fileId: "__s-fr2__" }),
    trash("family-from-root", { fileId: "__s-fr1__" }),
    trash("already-trashed", { fileId: "__s-ft1__" }),
    trash("partly-trashed-family", { fileId: "__s-ftv2__" }),
    trash("other-space", { fileId: "__s-fx1__" }),
    trash("screenshot", { fileId: "__s-fss__" }),
    trash("bot-file", { fileId: "__s-fbotfile__" }),
    trash("padded-id", { fileId: " __s-f1__ " }),
    ...shapeCases(trash, { fileId: "__s-f1__" }, ["fileId"]),

    // ---- files.restore ----------------------------------------------------------------
    restore("in-active-folder", { fileId: "__s-ft1__" }),
    restore("folder-trashed", { fileId: "__s-ft2__" }),
    restore("folder-other-space", { fileId: "__s-ft3__" }),
    restore("root-file", { fileId: "__s-ft4__" }),
    restore("family-from-version", { fileId: "__s-ftv2__" }),
    restore("family-from-root", { fileId: "__s-ftv1__" }),
    restore("already-active", { fileId: "__s-f2__" }),
    restore("already-active-family", { fileId: "__s-fr2__" }),
    restore("folder-deleted", { fileId: "__s-f2__" }, {
      seed: (async (seeded: Seeded) => {
        await system.fileFolder.update({ where: { id: id(seeded, "fa") }, data: { trashedAt: at(2), updatedAt: at(2) } });
      }) as never,
    }),
    restore("other-space", { fileId: "__s-fx3__" }),
    ...shapeCases(restore, { fileId: "__s-ft1__" }, ["fileId"]),

    // ---- files.deletePermanent --------------------------------------------------------
    deletePermanent("ok", { fileId: "__s-f1__" }),
    deletePermanent("trashed", { fileId: "__s-ft1__" }),
    deletePermanent("family-from-version", { fileId: "__s-fr2__" }),
    deletePermanent("family-from-root", { fileId: "__s-fr1__" }),
    deletePermanent("family-from-latest", { fileId: "__s-fr3__" }),
    deletePermanent("missing-blob", { fileId: "__s-fnoblob__" }),
    deletePermanent("shared-blob-key", { fileId: "__s-f1__" }, {
      seed: (async (seeded: Seeded) => {
        await system.artifact.update({ where: { id: id(seeded, "fother") }, data: { storageKey: "nblob-f1", updatedAt: at(12) } });
      }) as never,
    }),
    deletePermanent("other-space", { fileId: "__s-fx1__" }),
    deletePermanent("other-space-from-there", { fileId: "__s-fx1__" }, { space: 1 }),
    ...shapeCases(deletePermanent, { fileId: "__s-f1__" }, ["fileId"]),

    // ---- files.emptyTrash -------------------------------------------------------------
    emptyTrash("ok", {}),
    emptyTrash("no-input", undefined),
    emptyTrash("null-input", null),
    emptyTrash("array-input", []),
    emptyTrash("string-input", "x"),
    emptyTrash("extra-keys", { more: 1 }),
    emptyTrash("anonymous", {}, { anonymous: true }),
    emptyTrash("other-space", {}, { space: 1 }),
    emptyTrash("empty-space", {}, { space: 2 }),
    emptyTrash("nothing-trashed", {}, {
      seed: (async (seeded: Seeded) => {
        await system.artifact.deleteMany({ where: { spaceId: seeded.spaces[0], trashedAt: { not: null } } });
        await system.fileFolder.deleteMany({ where: { spaceId: seeded.spaces[0], trashedAt: { not: null } } });
      }) as never,
    }),
    emptyTrash("trashed-root-with-live-version", {}),
    emptyTrash("active-folder-with-trashed-file", {}),

    // ---- artifacts.create -------------------------------------------------------------
    artCreate("bot", { botId: "__s-fb1__", name: "New.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-no-mime-hint", { botId: "__s-fb1__", name: "New.md", mimeType: "application/octet-stream", contentBase64: b64("hello") }),
    artCreate("bot-description", { botId: "__s-fb1__", name: "New.txt", description: "  About  ", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-description-blank", { botId: "__s-fb1__", name: "New.txt", description: "   ", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-description-max", { botId: "__s-fb1__", name: "New.txt", description: "x".repeat(280), mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-description-over", { botId: "__s-fb1__", name: "New.txt", description: "x".repeat(281), mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-description-null", { botId: "__s-fb1__", name: "New.txt", description: null, mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-description-padded-max", { botId: "__s-fb1__", name: "New.txt", description: ` ${"x".repeat(279)} `, mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-version-2", { botId: "__s-fb1__", name: "Other.txt", mimeType: "text/plain", contentBase64: b64("hello") }, {
      seed: (async (seeded: Seeded) => {
        await file(seeded, "ao1", { name: "Other.txt", botId: id(seeded, "fb1"), updatedAt: at(40), createdAt: at(40) });
      }) as never,
    }),
    artCreate("bot-next-version", { botId: "__s-fb1__", name: "Notes.txt", mimeType: "text/plain", contentBase64: b64("v4") }),
    artCreate("bot-next-version-case", { botId: "__s-fb1__", name: "NOTES.TXT", mimeType: "text/plain", contentBase64: b64("v4") }),
    artCreate("bot-next-version-turkish-case", { botId: "__s-fb1__", name: "NOTES.txt", mimeType: "text/plain", contentBase64: b64("v4") }),
    artCreate("bot-other-bots-same-name", { botId: "__s-fb2__", name: "Notes.txt", mimeType: "text/plain", contentBase64: b64("v2") }),
    artCreate("bot-trashed-same-name", { botId: "__s-fb1__", name: "Trashed.txt", mimeType: "text/plain", contentBase64: b64("fresh") }),
    artCreate("bot-standalone-same-name", { botId: "__s-fb1__", name: "Standalone.txt", mimeType: "text/plain", contentBase64: b64("fresh") }),
    artCreate("bot-hidden-same-name", { botId: "__s-fb1__", name: "Hidden.txt", mimeType: "text/plain", contentBase64: b64("fresh") }),
    artCreate("bot-wildcard-percent", { botId: "__s-fb1__", name: "5%.txt", mimeType: "text/plain", contentBase64: b64("w") }),
    artCreate("bot-wildcard-underscore", { botId: "__s-fb1__", name: "a_c.txt", mimeType: "text/plain", contentBase64: b64("w") }),
    artCreate("bot-wildcard-literal", { botId: "__s-fb1__", name: "50%_off.txt", mimeType: "text/plain", contentBase64: b64("w") }),
    artCreate("bot-backslash-escape", { botId: "__s-fb1__", name: "a\\bc.txt", mimeType: "text/plain", contentBase64: b64("w") }),
    artCreate("bot-name-with-slash", { botId: "__s-fb1__", name: "dir/sub.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-control", { botId: "__s-fb1__", name: "a\u0001b.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-dot", { botId: "__s-fb1__", name: ".", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-padded", { botId: "__s-fb1__", name: "  padded.txt  ", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-max", { botId: "__s-fb1__", name: `${"x".repeat(251)}.txt`, mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-over", { botId: "__s-fb1__", name: "x".repeat(256), mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-empty", { botId: "__s-fb1__", name: "", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-slug-unicode", { botId: "__s-fb1__", name: "Kelvin \u212A report İ.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-slug-emoji", { botId: "__s-fb1__", name: "😀😀.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-slug-long", { botId: "__s-fb1__", name: `${"ab-".repeat(60)}.txt`, mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-slug-hidden-file", { botId: "__s-fb1__", name: ".gitignore", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-slug-trailing-dot", { botId: "__s-fb1__", name: "name.", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-slug-dashes", { botId: "__s-fb1__", name: "---.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-name-nel", { botId: "__s-fb1__", name: "\u0085n.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("group", { groupId: "__s-fg1__", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("group-first-member-by-created-at", { groupId: "__s-fg2__", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("group-next-version", { groupId: "__s-fg1__", name: "Group.txt", mimeType: "text/plain", contentBase64: b64("v2") }),
    artCreate("group-one-member", { groupId: "__s-fg1s__", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("group-archived", { groupId: "__s-fgar__", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("group-other-space", { groupId: "__s-fgx__", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("group-missing", { groupId: "nope", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("group-null-with-bot", { botId: "__s-fb1__", groupId: null, name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-null-with-group", { botId: null, groupId: "__s-fg1__", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("both-targets", { botId: "__s-fb1__", groupId: "__s-fg1__", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("neither-target", { name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("both-targets-and-bad-name", { botId: "__s-fb1__", groupId: "__s-fg1__", name: "", mimeType: "", contentBase64: "" }),
    artCreate("bot-empty-id", { botId: "", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-number", { botId: 5, name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-missing", { botId: "nope", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-archived", { botId: "__s-fbar__", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-other-space", { botId: "__s-fbx__", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    artCreate("bot-padded-id", { botId: " __s-fb1__ ", name: "G.txt", mimeType: "text/plain", contentBase64: b64("hello") }),
    // MIME policy: the chat-attachment one.
    ...[
      ["png", "pic.png", "image/png"],
      ["png-from-octet", "pic.png", "application/octet-stream"],
      ["png-wrong-hint", "pic.png", "text/plain"],
      ["jpg", "pic.JPG", "image/jpeg"],
      ["svg", "pic.svg", "image/svg+xml"],
      ["heic", "pic.heic", "image/heic"],
      ["bmp-hint", "pic.bmp", "image/bmp"],
      ["unknown-image-hint", "pic", "image/x-unknown"],
      ["pdf", "doc.pdf", "application/pdf"],
      ["md-as-text-plain", "doc.md", "text/plain"],
      ["sh-as-text-plain", "run.sh", "text/plain"],
      ["ts-as-text-plain", "a.ts", "text/plain"],
      ["py-as-octet", "a.py", "application/octet-stream"],
      ["yaml-as-text-plain", "a.yaml", "text/plain"],
      ["csv-as-excel", "a.csv", "application/vnd.ms-excel"],
      ["m4a-as-aac", "a.m4a", "audio/aac"],
      ["mp3", "a.mp3", "audio/mpeg"],
      ["mp3-wrong-hint", "a.mp3", "text/plain"],
      ["mp4", "a.mp4", "video/mp4"],
      ["webm", "a.webm", "video/webm"],
      ["zip", "a.zip", "application/zip"],
      ["tar-gz-compound", "a.tar.gz", "application/octet-stream"],
      ["tar-bz2-compound", "a.tar.bz2", "application/x-bzip2"],
      ["docx", "a.docx", "application/octet-stream"],
      ["json", "a.json", "application/json"],
      ["json-text", "a.json", "text/plain"],
      ["no-extension", "README", "text/plain"],
      ["no-extension-octet", "README", "application/octet-stream"],
      ["unknown-extension", "a.zzz", "application/octet-stream"],
      ["unknown-extension-text", "a.zzz", "text/x-weird"],
      ["unknown-extension-image", "a.zzz", "image/bmp"],
      ["audio-unlisted", "a.zzz", "audio/x-unlisted"],
      ["text-prefix", "a.zzz", "text/anything"],
      ["text-html-profile", "a.zzz", "text/html;profile=mcp-app"],
      ["charset-param", "a.txt", "text/plain; charset=utf-8"],
      ["upper-case-mime", "a.txt", "TEXT/PLAIN"],
      ["padded-mime", "a.txt", "  text/plain  "],
      ["semicolon-only", "a.txt", ";"],
      ["blank-mime", "a.txt", "   "],
      ["bad-syntax", "a.txt", "not a mime"],
      ["bad-syntax-slash", "a.txt", "/plain"],
      ["bad-syntax-two-slashes", "a.txt", "text/plain/x"],
      ["kelvin-mime", "a.zzz", "image/\u212A"],
      ["blocked-mime", "a.txt", "application/x-msdownload"],
      ["blocked-mime-upper", "a.txt", "Application/X-MSDOS-Program; x=1"],
      ["blocked-mime-pe", "a.txt", "application/vnd.microsoft.portable-executable"],
      ["blocked-ext-exe", "run.exe", "application/octet-stream"],
      ["blocked-ext-upper", "RUN.EXE", "text/plain"],
      ["blocked-ext-padded", " run.dll ", "text/plain"],
      ["blocked-ext-msi", "run.msi", "text/plain"],
      ["blocked-ext-scr", "run.scr", "text/plain"],
      ["blocked-ext-com", "run.com", "text/plain"],
      ["blocked-ext-pif", "run.pif", "text/plain"],
      ["blocked-ext-not-last", "run.exe.txt", "text/plain"],
      ["blocked-ext-last", "run.txt.exe", "text/plain"],
      ["drive-blocked-not-here", "run.bat", "text/plain"],
      ["drive-blocked-sh", "run.js", "application/javascript"],
      ["drive-blocked-apk", "run.apk", "application/octet-stream"],
      ["dot-only", ".", "text/plain"],
    ].map(([label, name, mime]) => artCreate(`mime-${label}`, { botId: "__s-fb1__", name, mimeType: mime, contentBase64: b64("body") })),
    // Content policy.
    artCreate("content-empty", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "" }),
    artCreate("content-blank", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "   " }),
    artCreate("content-padded", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: ` ${b64("hello")} ` }),
    artCreate("content-newline-inside", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "aGVs\nbG8=" }),
    artCreate("content-bad-length", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "aGVsbG8" }),
    artCreate("content-bad-char", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "aGVs*G8=" }),
    artCreate("content-url-safe", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "aGVs-G8_" }),
    artCreate("content-padding-middle", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "aG=sbG8=" }),
    artCreate("content-three-equals", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "aGVsb===" }),
    artCreate("content-only-padding", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "====" }),
    artCreate("content-non-canonical-tail", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "QR==" }),
    artCreate("content-one-byte", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "QQ==" }),
    artCreate("content-binary", { botId: "__s-fb1__", name: "a.bin", mimeType: "application/octet-stream", contentBase64: Buffer.from([0, 255, 1, 254, 2]).toString("base64") }),
    artCreate("content-non-ascii", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: "ééé=" }),
    artCreate("content-number", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: 5 }),
    artCreate("content-missing", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain" }),
    artCreate("content-null", { botId: "__s-fb1__", name: "a.txt", mimeType: "text/plain", contentBase64: null }),
    artCreate("content-at-limit", { botId: "__s-fb1__", name: "big.bin", mimeType: "application/octet-stream", contentBase64: Buffer.alloc(10 * 1024 * 1024, 1).toString("base64") }),
    artCreate("content-over-limit", { botId: "__s-fb1__", name: "big.bin", mimeType: "application/octet-stream", contentBase64: Buffer.alloc(10 * 1024 * 1024 + 1, 1).toString("base64") }),
    artCreate("content-over-limit-length", { botId: "__s-fb1__", name: "big.bin", mimeType: "application/octet-stream", contentBase64: "A".repeat(13_981_020) }),
    artCreate("content-over-limit-non-ascii", { botId: "__s-fb1__", name: "big.bin", mimeType: "application/octet-stream", contentBase64: "é".repeat(13_981_020) }),
    artCreate("mime-missing", { botId: "__s-fb1__", name: "a.txt", contentBase64: b64("x") }),
    artCreate("mime-empty", { botId: "__s-fb1__", name: "a.txt", mimeType: "", contentBase64: b64("x") }),
    artCreate("mime-number", { botId: "__s-fb1__", name: "a.txt", mimeType: 5, contentBase64: b64("x") }),
    artCreate("name-missing", { botId: "__s-fb1__", mimeType: "text/plain", contentBase64: b64("x") }),
    artCreate("name-null", { botId: "__s-fb1__", name: null, mimeType: "text/plain", contentBase64: b64("x") }),
    artCreate("name-number", { botId: "__s-fb1__", name: 5, mimeType: "text/plain", contentBase64: b64("x") }),
    artCreate("name-array", { botId: "__s-fb1__", name: ["x"], mimeType: "text/plain", contentBase64: b64("x") }),
    artCreate("all-invalid", { botId: 1, groupId: 2, name: 3, description: 4, mimeType: 5, contentBase64: 6, clientNonce: 7 }),
    artCreate("all-null", { botId: null, groupId: null, name: null, description: null, mimeType: null, contentBase64: null, clientNonce: null }),
    // Replay.
    artCreate("nonce-new", { botId: "__s-fb1__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "fresh-nonce" }),
    artCreate("nonce-replay", { botId: "__s-fb1__", name: "Other name.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "nonce-1" }),
    artCreate("nonce-replay-skips-validation", { botId: "__s-fb1__", name: "bad.exe", mimeType: "text/plain", contentBase64: "!!!", clientNonce: "nonce-1" }),
    artCreate("nonce-replay-wrong-bot", { botId: "__s-fb2__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "nonce-1" }),
    artCreate("nonce-replay-bot-vs-group", { groupId: "__s-fg1__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "nonce-1" }),
    artCreate("nonce-replay-group", { groupId: "__s-fg1__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "nonce-g" }),
    artCreate("nonce-replay-group-first-member-changed", { groupId: "__s-fg2__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "nonce-g" }, {
      seed: (async (seeded: Seeded) => {
        await system.artifact.update({ where: { id: id(seeded, "an2") }, data: { groupId: id(seeded, "fg2"), updatedAt: at(40) } });
      }) as never,
    }),
    artCreate("nonce-replay-group-vs-bot", { botId: "__s-fb2__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "nonce-g" }),
    artCreate("nonce-other-user", { botId: "__s-fb1__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "nonce-1" }, {
      seed: (async (seeded: Seeded) => {
        await system.artifact.update({ where: { id: id(seeded, "an1") }, data: { userId: `${seeded.userId}-other`, updatedAt: at(40) } });
      }) as never,
    }),
    artCreate("nonce-empty", { botId: "__s-fb1__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "" }),
    artCreate("nonce-max", { botId: "__s-fb1__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "n".repeat(200) }),
    artCreate("nonce-over", { botId: "__s-fb1__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "n".repeat(201) }),
    artCreate("nonce-null", { botId: "__s-fb1__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: null }),
    artCreate("nonce-replay-archived-bot", { botId: "__s-fbar__", name: "N.txt", mimeType: "text/plain", contentBase64: b64("x"), clientNonce: "nonce-1" }),
    // The next version number is held by a trashed row of the same family: every attempt hits the
    // unique (family, version) index, and the fifth failure is the answer.
    artCreate("version-clash-500", { botId: "__s-fb1__", name: "Clash.txt", mimeType: "text/plain", contentBase64: b64("x") }, {
      seed: (async (seeded: Seeded) => {
        await file(seeded, "ac1", { name: "Clash.txt", botId: id(seeded, "fb1"), updatedAt: at(40), createdAt: at(40) });
        await file(seeded, "ac2", { name: "Clash.txt", botId: id(seeded, "fb1"), version: 2, rootArtifactId: id(seeded, "ac1"), trashedAt: at(1), updatedAt: at(40), createdAt: at(40) });
      }) as never,
    }),
    artCreate("null-input", null),
    artCreate("array-input", []),
    artCreate("string-input", "x"),
    artCreate("no-input", undefined),
    artCreate("empty-input", {}),
    artCreate("extra-keys", { botId: "__s-fb1__", name: "E.txt", mimeType: "text/plain", contentBase64: b64("x"), more: 1, folderId: "__s-fa__", source: "bot" }),
    artCreate("anonymous", { botId: "__s-fb1__", name: "E.txt", mimeType: "text/plain", contentBase64: b64("x") }, { anonymous: true }),
    artCreate("space-two", { botId: "__s-fb1__", name: "E.txt", mimeType: "text/plain", contentBase64: b64("x") }, { space: 1 }),
    artCreate("space-two-own-bot", { botId: "__s-fbx__", name: "E.txt", mimeType: "text/plain", contentBase64: b64("x") }, { space: 1 }),

    // ---- artifacts.remove -------------------------------------------------------------
    artRemove("root", { artifactId: "__s-am1__" }),
    artRemove("version", { artifactId: "__s-am2__" }),
    artRemove("latest-version", { artifactId: "__s-am3__" }),
    artRemove("single", { artifactId: "__s-ag1__" }),
    artRemove("group-file", { artifactId: "__s-ag1__" }),
    artRemove("trashed", { artifactId: "__s-atr__" }),
    artRemove("drive-file", { artifactId: "__s-f2__" }),
    artRemove("drive-family", { artifactId: "__s-fr2__" }),
    artRemove("missing-blob", { artifactId: "__s-fnoblob__" }),
    artRemove("step-screenshot", { artifactId: "__s-fss__" }),
    artRemove("step-screenshot-version", { artifactId: "__s-fss2__" }),
    artRemove("mcp-app", { artifactId: "__s-fapp__" }),
    artRemove("other-space", { artifactId: "__s-fx1__" }),
    artRemove("other-space-from-there", { artifactId: "__s-fx1__" }, { space: 1 }),
    artRemove("unknown", { artifactId: "nope" }),
    artRemove("padded-id", { artifactId: " __s-am1__ " }),
    artRemove("version-of-screenshot-family-root-hidden", { artifactId: "__s-am1__" }, {
      seed: (async (seeded: Seeded) => {
        await system.artifact.update({ where: { id: id(seeded, "am2") }, data: { mimeType: "image/png;profile=step-screenshot", updatedAt: at(41) } });
      }) as never,
    }),
    artRemove("shared-blob", { artifactId: "__s-am1__" }, {
      seed: (async (seeded: Seeded) => {
        await system.artifact.update({ where: { id: id(seeded, "aother") }, data: { storageKey: "nblob-am1", updatedAt: at(40) } });
      }) as never,
    }),
    ...shapeCases(artRemove, { artifactId: "__s-am1__" }, ["artifactId"]),
    // ---- POST /api/v1/files (live Go handler): the file name -----------------------------------
    // normalizeUploadFilename (common.ts:303-307) trims nothing, so a blank name reaches
    // validateDriveName and is refused, not stored as "upload".
    upload("name-ok", form("ok.txt")),
    upload("name-blank", form("   ")),
    upload("name-single-space", form(" ")),
    upload("name-nbsp", form("\u00a0")),
    upload("name-ideographic-space", form("\u3000")),
    upload("name-line-separator", form("\u2028")),
    upload("name-dir-blank", form("dir/   ")),
    upload("name-dir-nbsp", form("a/\u00a0")),
    upload("name-nel", form("\u0085")),
    upload("name-dir-nel", form("a/\u0085")),
    upload("name-empty", form("")),
    upload("name-absent", form(undefined)),
    upload("name-trailing-slash", form("x/")),
    upload("name-double-slash", form("//")),
    upload("name-dot", form(".")),
    upload("name-dotdot", form("..")),
    upload("name-padded", form("  padded.txt  ")),
    upload("name-field-blank", { multipart: { fields: [["name", "   "]], filename: "fromfile.txt", contentType: "text/plain", content: "x" } }),
    upload("name-field-wins", { multipart: { fields: [["name", "field.txt"]], filename: "fromfile.txt", contentType: "text/plain", content: "x" } }),
    upload("name-header-blank", { ...form("viafile.txt"), headers: { "x-file-name": "   " } }),
    upload("name-header-blank-no-file-name", { ...form(undefined), headers: { "x-file-name": "   " } }),
    upload("raw-no-name", { raw: { contentType: "text/plain", content: "raw" } }),
    upload("raw-blank-name", { raw: { contentType: "text/plain", content: "raw" }, headers: { "x-file-name": "   " } }),
    upload("raw-query-blank-name", { raw: { contentType: "text/plain", content: "raw" }, query: { name: "%C2%A0" } }),
    upload("raw-named", { raw: { contentType: "text/plain", content: "raw" }, query: { name: "named.txt" } }),
    upload("anonymous", form("ok.txt"), { anonymous: true }),
    upload("space-two", form("ok.txt"), { space: 1 }),
    // ---- POST /api/v1/files: the version family (withResolvedArtifactVersion) -------------------
    // A chat upload with a run id is not handed to the Go-only upload organizer, which would file
    // a bot's upload into the bot's folder a moment later; TypeScript has no organizer.
    upload("family-bot-chains", { ...form("Notes.txt"), query: { botId: "__s-fb1__", source: "chat", runId: "run-n2" } }),
    upload("family-bot-case-insensitive", { ...form("NOTES.TXT"), query: { botId: "__s-fb1__", source: "chat", runId: "run-n2" } }),
    upload("family-bot-ilike-wildcard", { ...form("a_c.txt"), query: { botId: "__s-fb1__", source: "chat", runId: "run-n2" } }),
    upload("family-bot-percent-wildcard", { ...form("50%.txt"), query: { botId: "__s-fb1__", source: "chat", runId: "run-n2" } }),
    upload("family-bot-hidden-not-joined", { ...form("Hidden.txt"), query: { botId: "__s-fb1__", source: "chat", runId: "run-n2" } }),
    upload("family-bot-trashed-not-joined", { ...form("Trashed.txt"), query: { botId: "__s-fb1__", source: "chat", runId: "run-n2" } }),
    upload("family-bot-standalone-not-joined", { ...form("Standalone.txt"), query: { botId: "__s-fb1__", source: "chat", runId: "run-n2" } }),
    upload("family-other-bot", { ...form("Notes.txt"), query: { botId: "__s-fb2__", source: "chat", runId: "run-n2" } }),
    upload("family-bot-in-folder-new", { ...form("Notes.txt"), query: { botId: "__s-fb1__", source: "chat", runId: "run-n2", folderId: "__s-fa__" } }),
    upload("family-group", { ...form("Group.txt"), query: { botId: "__s-fb2__", groupId: "__s-fg1__", source: "chat", runId: "run-n2" } }),
    upload("family-drive-root", form("file.txt")),
    upload("family-drive-folder", { ...form("file.txt"), query: { folderId: "__s-fa__" } }),
    upload("family-drive-folder-case", { ...form("FILE.TXT"), query: { folderId: "__s-fa__" } }),
    upload("family-drive-trashed-folder", { ...form("file.txt"), query: { folderId: "__s-ftr__" } }),
    upload("family-drive-missing-folder", { ...form("file.txt"), query: { folderId: "nope" } }),
    upload("family-nonce-replay", { ...form("Nonce.txt"), query: { botId: "__s-fb1__", source: "chat", runId: "run-n2", clientNonce: "nonce-1" } }),
    upload("family-nonce-new", { ...form("Fresh.txt"), query: { clientNonce: "fresh-nonce" } }),
    upload("family-bot-missing", { ...form("x.txt"), query: { botId: "nope" } }),
    upload("family-group-missing", { ...form("x.txt"), query: { groupId: "nope" } }),
    upload("source-bot-folder", { ...form("fromBot.txt"), query: { botId: "__s-fb1__", source: "bot" } }),
    upload("source-invalid", { ...form("x.txt"), query: { source: "elsewhere" } }),
    upload("description-trim", { ...form("d.txt"), query: { description: "  padded  " } }),
    upload("description-blank", { ...form("d.txt"), query: { description: "\u00a0" } }),
    upload("description-280-emoji", { ...form("d.txt"), query: { description: "😀".repeat(280) } }),
    upload("description-281-emoji", { ...form("d.txt"), query: { description: "😀".repeat(281) } }),
    upload("description-nbsp-padded-280", { ...form("d.txt"), query: { description: `\u00a0${"x".repeat(280)}\u00a0` } }),
    // rpcBodyLimit caps a signed-in caller's body only (request-body-limit.ts:73-90): the public
    // health procedure answers a signed-out caller's oversized body, and 413s a signed-in one.
    {
      name: "n2-drive-health-body-17mib-anonymous",
      procedure: "health",
      input: { pad: "x".repeat(17 * 1024 * 1024) },
      anonymous: true,
      settleMs: 100,
    } as Case,
    {
      name: "n2-drive-health-body-17mib-signed-in",
      procedure: "health",
      input: { pad: "x".repeat(17 * 1024 * 1024) },
      settleMs: 100,
    } as Case,
  ];
  return cases;
}
