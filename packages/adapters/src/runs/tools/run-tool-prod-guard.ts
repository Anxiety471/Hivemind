import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ShellGuardOptions } from "@rakazo/core";
import {
  DEFAULT_PROTECTED_ROOTS,
  dataRootsToIgnore,
  inspectShellCommand,
  prodGuardClass,
  prodGuardReason,
  runTriggerCanAsk,
  shellCommandText,
  shellScriptMatches,
} from "@rakazo/core";
import { JsonColumnMismatchError, readJsonColumn, reportJsonColumnOnce } from "@rakazo/db";
import { z } from "zod";
import { sandboxKindCapabilities } from "../../computers/sandbox/sandbox-kind-capabilities.js";
import { resolveBotWorkspaceCwd } from "../../computers/screens/computer-support.js";
import type { RunContext } from "../assembly/run-context.js";
import { refusal } from "../turn/tool-refusal.js";
import type { AppliedEffect } from "./run-tool-gate.js";

/** A shell call that a prod-guard class matches, and whether this run has a person to ask. */
export interface ProdGuardHit {
  readonly guardClass: string;
  readonly reason: string;
  readonly askable: boolean;
}

const WriteFileRequest = z.object({ path: z.string(), content: z.string() });
const EXTERNAL_EFFECT_COLUMN = { table: "external_effects", column: "request" } as const;

let checkoutRoot: string | undefined;
let cachedCheckoutDataRoot: string | undefined;

/**
 * The checkout this server runs from: the nearest directory above this module that holds
 * pnpm-workspace.yaml, or the working directory when none is found. Resolved once and cached, so a
 * host with another layout protects whatever checkout the server runs from.
 */
export function liveDeployRoot(): string {
  checkoutRoot ??= findCheckoutRoot();
  return checkoutRoot;
}

function findCheckoutRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return process.cwd();
    dir = parent;
  }
}

/**
 * The data folder the environment names: DATA_DIR the way the API and worker read it (an empty value
 * is unset), else the data folder of the checkout. Resolved once and cached.
 */
export function checkoutDataRoot(): string {
  cachedCheckoutDataRoot ??= path.resolve(
    process.env.DATA_DIR?.trim() || path.join(liveDeployRoot(), "data"),
  );
  return cachedCheckoutDataRoot;
}

/**
 * The data folder this run's runtime writes to: the same resolution the computer lifecycle uses for
 * its home folders, so a dev start from a subfolder of the checkout is covered too. Depends on the
 * run's dependencies, so it is not cached.
 */
export function runtimeDataRoot(ctx: RunContext): string {
  return path.resolve(ctx.deps.dataDir ?? "./data");
}

/** Whether the computer a shell call runs on has a native shell, read without starting it. */
function nativeShellComputer(computer: RunContext["computer"]): boolean {
  // Until the computer starts, it may be the kind it stores or the kind it starts as. Either one with
  // a native shell is enough to seed the cwd: over-protecting a cwd is the safe error.
  const kinds = computer.lazy.ready
    ? [computer.lazy.ready.kind]
    : [computer.stored.kind, computer.kind ?? computer.stored.kind];
  return kinds.some((kind) => sandboxKindCapabilities(kind).nativeShell);
}

/**
 * The static roots plus the checkout this server runs from; the data folder is ignored. A native
 * shell starts in the directory the call asks for, so that directory seeds the relative paths; a
 * remote or container computer's cwd is confined under its workspace, so it is not used.
 */
function guardOptions(ctx: RunContext, args: Record<string, unknown>): ShellGuardOptions {
  const requested = args.cwd ? String(args.cwd) : undefined;
  const cwd = nativeShellComputer(ctx.computer)
    ? resolveBotWorkspaceCwd(ctx.computer.mode, ctx.bot.id, requested)
    : undefined;
  const protectedRoots = [...DEFAULT_PROTECTED_ROOTS, liveDeployRoot()];
  return {
    protectedRoots,
    // Data is not code, so the folders it lives in are not protected, even inside the checkout. A
    // data root that is not strictly inside a protected root would unguard the code beside it.
    ignoredRoots: dataRootsToIgnore(protectedRoots, [runtimeDataRoot(ctx), checkoutDataRoot()]),
    ...(cwd !== undefined && path.posix.isAbsolute(cwd) ? { cwd } : {}),
  };
}

/**
 * The guard's verdict on a shell call: the text the shell handler runs, or a script it runs that
 * this run wrote (one level deep). Other tools are never guarded.
 */
export async function prodGuardHit(
  ctx: RunContext,
  name: string,
  args: Record<string, unknown>,
): Promise<ProdGuardHit | undefined> {
  if (name !== "shell") return undefined;
  const options = guardOptions(ctx, args);
  const inspection = inspectShellCommand(shellCommandText(args), options);
  const guardClass =
    inspection.guard ?? (await writtenScriptClass(ctx, inspection.scripts, options));
  if (!guardClass) return undefined;
  return {
    guardClass,
    reason: prodGuardReason(guardClass),
    askable: !ctx.state.preparing && runTriggerCanAsk(ctx.run.trigger),
  };
}

/**
 * Only a script the command runs is looked up in the run's own write_file effects, and only the
 * ones that were not refused. A stored request that no longer reads as a write is skipped, as any
 * other unreadable row is.
 */
async function writtenScriptClass(
  ctx: RunContext,
  scripts: string[],
  options: ShellGuardOptions,
): Promise<string | undefined> {
  if (scripts.length === 0) return undefined;
  const writes = await ctx.deps.prisma.externalEffect.findMany({
    where: { runId: ctx.runId, kind: "write_file", status: { not: "denied" } },
    select: { id: true, request: true },
  });
  for (const write of writes) {
    let written: z.infer<typeof WriteFileRequest>;
    try {
      written = readJsonColumn(
        WriteFileRequest,
        write.request,
        { ...EXTERNAL_EFFECT_COLUMN, id: write.id },
        "reject",
      );
    } catch (error) {
      if (!(error instanceof JsonColumnMismatchError)) throw error;
      reportJsonColumnOnce("write_file effect request does not match its schema", {
        ...EXTERNAL_EFFECT_COLUMN,
        id: write.id,
      });
      continue;
    }
    if (scripts.some((script) => shellScriptMatches(script, written.path))) {
      const guardClass = prodGuardClass(written.content, options);
      if (guardClass) return guardClass;
    }
  }
  return undefined;
}

/**
 * Records the guard's reason on the call's effect, the row an audit joins to its approval. A run
 * with nobody to ask is refused here; a run with a person keeps the card. Returns the refusal, or
 * undefined to continue to the card.
 */
export async function applyProdGuard(
  ctx: RunContext,
  applied: AppliedEffect | undefined,
  hit: ProdGuardHit,
): Promise<{ error: string } | undefined> {
  if (applied) {
    await ctx.deps.prisma.externalEffect.update({
      where: { id: applied.effect.id },
      data: { reviewReason: hit.reason },
    });
  }
  if (hit.askable) return undefined;
  if (applied) {
    await ctx.deps.prisma.externalEffect.updateMany({
      where: { id: applied.effect.id, status: "intended" },
      data: { status: "denied" },
    });
  }
  return refusal(
    "prod_guard_unattended",
    `This shell command matched the prod guard (${hit.guardClass}), and a ${ctx.run.trigger} run cannot ask a person. Run it from an interactive chat so a person can approve it, or have an operator run it. Don't retry; tell the user.`,
  );
}
