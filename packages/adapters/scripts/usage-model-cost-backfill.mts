/**
 * Backfills usage_records.modelCostUsd (and modelPricingVersion) for history recorded before the
 * column existed. Each row is priced at its model's catalog rates, the same rule the live path
 * applies (packages/adapters/src/runtime/pi/models/model-pricing.ts); nothing else changes.
 *
 *   DATABASE_MIGRATION_URL=... pnpm --filter @rakazo/adapters exec tsx scripts/usage-model-cost-backfill.mts          # dry run
 *   DATABASE_MIGRATION_URL=... pnpm --filter @rakazo/adapters exec tsx scripts/usage-model-cost-backfill.mts --apply  # write
 *
 * Writes go in batches of BATCH rows per UPDATE; each batch commits on its own, and the audit
 * trigger records every changed row, as it does for any usage correction. Re-running is safe:
 * only rows with a null modelCostUsd are touched. Rows with no tokens stay unpriced.
 */
import { createRequire } from "node:module";
import { modelPriceFor } from "../src/runtime/pi/models/model-pricing.ts";

interface PgResult {
  rows: Record<string, unknown>[];
  rowCount: number | null;
}
interface PgClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<PgResult>;
}

const require = createRequire(import.meta.url);
const { Client } = require("pg") as {
  Client: new (config: { connectionString: string }) => PgClient;
};

const BATCH = 2000;
const apply = process.argv.includes("--apply");
// biome-ignore lint/suspicious/noUndeclaredEnvVars: manual one-off script, not a turbo task
const url = process.env.DATABASE_MIGRATION_URL;
if (!url)
  throw new Error(
    "DATABASE_MIGRATION_URL is required (the owner role, which may update usage_records)",
  );

const client = new Client({ connectionString: url });
await client.connect();
try {
  // A rejected call generated nothing, so it costs nothing at any model's rates.
  let rejected = 0;
  if (apply) {
    for (;;) {
      const result = await client.query(
        `UPDATE usage_records SET "modelCostUsd" = 0
         WHERE id IN (SELECT id FROM usage_records
                      WHERE "usageSource" = 'provider-rejected' AND "modelCostUsd" IS NULL LIMIT $1)`,
        [BATCH],
      );
      rejected += result.rowCount ?? 0;
      if (!result.rowCount) break;
    }
  }
  const rejectedPending = (
    await client.query(
      `SELECT COUNT(*)::int AS n FROM usage_records WHERE "usageSource" = 'provider-rejected' AND "modelCostUsd" IS NULL`,
    )
  ).rows[0]?.n;

  const models = (
    await client.query(
      `SELECT model, COUNT(*)::int AS rows FROM usage_records
       WHERE "modelCostUsd" IS NULL AND "inputTokens" IS NOT NULL AND "outputTokens" IS NOT NULL
         AND "usageSource" IS DISTINCT FROM 'provider-rejected'
       GROUP BY model ORDER BY rows DESC`,
    )
  ).rows;

  const report: { model: string; rows: number; priced: number; unpriced: number; note: string }[] =
    [];
  for (const row of models) {
    const model = String(row.model);
    const rows = Number(row.rows);
    const price = modelPriceFor(model);
    const rates = price?.rates ?? null;
    if (!rates) {
      report.push({
        model,
        rows,
        priced: 0,
        unpriced: rows,
        note: "no catalog listing with a price",
      });
      continue;
    }
    if (!apply) {
      report.push({ model, rows, priced: rows, unpriced: 0, note: "would price" });
      continue;
    }
    let priced = 0;
    for (;;) {
      // Same arithmetic as priceCall: input, output, cache read, cache write; unreported cache is 0.
      const result = await client.query(
        `UPDATE usage_records SET
           "modelCostUsd" = (("inputTokens" * $2::float8 + "outputTokens" * $3::float8
                              + COALESCE("cacheReadTokens", 0) * $4::float8
                              + COALESCE("cacheWriteTokens", 0) * $5::float8) / 1000000.0),
           "modelPricingVersion" = $6
         WHERE id IN (
           SELECT id FROM usage_records
           WHERE model = $1 AND "modelCostUsd" IS NULL AND "inputTokens" IS NOT NULL AND "outputTokens" IS NOT NULL
             AND "usageSource" IS DISTINCT FROM 'provider-rejected'
           LIMIT ${BATCH})`,
        [
          model,
          rates.input,
          rates.output,
          rates.cacheRead,
          rates.cacheWrite,
          price?.pricingVersion ?? "",
        ],
      );
      priced += result.rowCount ?? 0;
      if (!result.rowCount) break;
    }
    report.push({ model, rows, priced, unpriced: rows - priced, note: "priced" });
  }

  const unpricedTotal = report.reduce((sum, row) => sum + row.unpriced, 0);
  // biome-ignore lint/suspicious/noConsole: the one-off report is the script output.
  console.log(
    JSON.stringify(
      { apply, rejectedSet: rejected, rejectedPending, models: report, unpricedTotal },
      null,
      2,
    ),
  );
} finally {
  await client.end();
}
