import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ShellGuardOptions } from "@rakazo/core";
import {
  DEFAULT_PROTECTED_ROOTS,
  inspectShellCommand,
  prodGuardClass,
  prodGuardReason,
  runTriggerCanAsk,
  shellCommandText,
  shellScriptMatches,
} from "@rakazo/core";
import { JsonColumnMismatchError, readJsonColumn, reportJsonColumnOnce } from "@rakazo/db";
import { z } from "zod";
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

/** The static roots plus the checkout this server runs from. */
function guardOptions(): ShellGuardOptions {
  return { protectedRoots: [...DEFAULT_PROTECTED_ROOTS, liveDeployRoot()] };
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
  const options = guardOptions();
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
