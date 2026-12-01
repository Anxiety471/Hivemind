import { createLogger, createTestSink, installLogger } from "@rakazo/logging";
import type { Pool, PoolClient } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDb,
  databasePoolContext,
  installSaturationReport,
  isPoolCheckoutTimeout,
  isTooManyDatabaseConnections,
  parsePositiveInteger,
  retryOnTooManyConnections,
} from "./client.js";

const pools: Array<{ end: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.end()));
});

describe("createDb", () => {
  it("caps the pg pool and swallows idle-client errors so they cannot crash the process", () => {
    const { pool } = createDb("postgres://rakazo:rakazo@127.0.0.1:9/rakazo", {
      poolMax: 3,
      applicationName: "rakazo-test",
    });
    pools.push(pool);

    expect(pool.options.max).toBe(3);
    expect(pool.options.connectionTimeoutMillis).toBe(10_000);
    expect(pool.options.idleTimeoutMillis).toBe(0);
    expect(pool.options.application_name).toBe("rakazo-test");
    expect(pool.listenerCount("error")).toBeGreaterThan(0);
    expect(pool.listenerCount("connect")).toBeGreaterThan(0);

    expect(() => pool.emit("error", new Error("idle client lost"))).not.toThrow();
  });

  it("defaults to a four-connection pool", () => {
    const { pool } = createDb("postgres://rakazo:rakazo@127.0.0.1:9/rakazo");
    pools.push(pool);
    expect(pool.options.max).toBe(4);
  });

  it("lets a transaction wait for a busy pool past Prisma's 2s default", async () => {
    const { prisma, pool } = createDb("postgres://rakazo:rakazo@127.0.0.1:9/rakazo");
    pools.push(pool);
    const released = new Error("connection freed after 2.5s");
    pool.connect = (() =>
      new Promise((_, reject) => setTimeout(() => reject(released), 2_500))) as Pool["connect"];

    await expect(prisma.$transaction(async () => "done")).rejects.toThrow(released.message);
  });

  it("refuses local master keys when a key manager is configured", () => {
    vi.stubEnv("MASTER_KEY_PROVIDER", "aws-kms");
    try {
      expect(() => createDb("postgres://rakazo:rakazo@127.0.0.1:9/rakazo")).toThrow(
        "MASTER_KEY_PROVIDER needs createDb(url, { keyProvider })",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("parsePositiveInteger", () => {
  it("falls back when the value is missing, zero, or not an integer", () => {
    expect(parsePositiveInteger(undefined, 8)).toBe(8);
    expect(parsePositiveInteger("0", 8)).toBe(8);
    expect(parsePositiveInteger("nope", 8)).toBe(8);
    expect(parsePositiveInteger("6", 8)).toBe(6);
  });
});

describe("isPoolCheckoutTimeout", () => {
  it("matches only pg-pool's checkout timeout", () => {
    expect(isPoolCheckoutTimeout(new Error("timeout exceeded when trying to connect"))).toBe(true);
    expect(
      isPoolCheckoutTimeout(new Error("Connection terminated due to connection timeout")),
    ).toBe(false);
    expect(isPoolCheckoutTimeout(undefined)).toBe(false);
  });
});

describe("isTooManyDatabaseConnections", () => {
  it("recognises Prisma P2037 and Postgres 53300", () => {
    expect(isTooManyDatabaseConnections({ code: "P2037" })).toBe(true);
    expect(isTooManyDatabaseConnections({ code: "53300" })).toBe(true);
    expect(
      isTooManyDatabaseConnections(
        new Error("Too many database connections opened: sorry, too many clients already"),
      ),
    ).toBe(true);
    expect(isTooManyDatabaseConnections(new Error("relation does not exist"))).toBe(false);
    expect(isTooManyDatabaseConnections(undefined)).toBe(false);
  });

  it("walks a nested cause, matching the pg-pool unhandledRejection shape", () => {
    const root = Object.assign(new Error("sorry, too many clients already"), { code: "53300" });
    expect(isTooManyDatabaseConnections(new Error("pool.connect failed", { cause: root }))).toBe(
      true,
    );
  });
});

describe("retryOnTooManyConnections", () => {
  it("retries 53300 and returns the first success", async () => {
    const sleep = vi.fn(async () => undefined);
    let attempts = 0;
    const result = await retryOnTooManyConnections(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw Object.assign(new Error("sorry, too many clients already"), { code: "53300" });
        }
        return "ok";
      },
      { sleep },
    );
    expect(result).toBe("ok");
    expect(attempts).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("does not retry unrelated failures", async () => {
    const error = new Error("relation does not exist");
    await expect(
      retryOnTooManyConnections(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
  });
});

describe("installSaturationReport", () => {
  it("warns once per interval when a checkout waited for a connection", async () => {
    const sink = createTestSink();
    installLogger(createLogger({ service: "rakazo-api", sinks: [sink], level: "debug" }));
    let clock = 0;
    const waits = [1_500, 10, 2_000, 10_000];
    const pool = {
      options: { max: 4 },
      totalCount: 4,
      idleCount: 0,
      waitingCount: 3,
      connect: (callback?: (err: undefined, client: PoolClient, done: () => void) => void) => {
        clock += waits.shift() ?? 0;
        const client = {} as PoolClient;
        if (!callback) return Promise.resolve(client);
        callback(undefined, client, () => undefined);
      },
    } as unknown as Pool;
    installSaturationReport(pool, "rakazo-api", () => clock);

    await pool.connect();
    pool.connect(() => undefined);
    await pool.connect();
    await pool.connect();

    const warnings = sink.events.filter((event) => event.message === "db.pool.saturated");
    expect(warnings).toMatchObject([
      {
        "db.pool.name": "rakazo-api",
        "db.pool.max": 4,
        "db.pool.waiting": 3,
        "db.pool.wait_ms": 1_500,
      },
      { "db.pool.wait_ms": 10_000 },
    ]);
  });

  it("attributes a checkout timeout to its pool, same instance, with one warning", async () => {
    const sink = createTestSink();
    installLogger(createLogger({ service: "rakazo-api", sinks: [sink], level: "debug" }));
    let clock = 0;
    const timeout = new Error("timeout exceeded when trying to connect");
    const pool = {
      options: { max: 4 },
      totalCount: 4,
      idleCount: 0,
      waitingCount: 2,
      connect: () => {
        clock += 10_000;
        return Promise.reject(timeout);
      },
    } as unknown as Pool;
    installSaturationReport(pool, "rakazo-worker", () => clock);

    const failure = await pool.connect().then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBe(timeout);
    expect(timeout.message).toBe("timeout exceeded when trying to connect");
    expect(databasePoolContext(timeout)).toEqual({
      name: "rakazo-worker",
      max: 4,
      total: 4,
      idle: 0,
      waiting: 2,
      waitMs: 10_000,
    });
    const warnings = sink.events.filter((event) => event.message === "db.pool.checkout_timeout");
    expect(warnings).toMatchObject([
      {
        level: "warn",
        "db.pool.name": "rakazo-worker",
        "db.pool.max": 4,
        "db.pool.total": 4,
        "db.pool.idle": 0,
        "db.pool.waiting": 2,
        "db.pool.wait_ms": 10_000,
      },
    ]);
  });

  it("attributes a callback checkout timeout the same way", () => {
    const sink = createTestSink();
    installLogger(createLogger({ service: "rakazo-api", sinks: [sink], level: "debug" }));
    let clock = 0;
    const timeout = new Error("timeout exceeded when trying to connect");
    const pool = {
      options: { max: 2 },
      totalCount: 2,
      idleCount: 0,
      waitingCount: 1,
      connect: (callback?: (err: Error, client: undefined, done: () => void) => void) => {
        clock += 10_000;
        callback?.(timeout, undefined, () => undefined);
      },
    } as unknown as Pool;
    installSaturationReport(pool, "rakazo-keys", () => clock);

    let received: unknown;
    pool.connect((err) => {
      received = err;
    });

    expect(received).toBe(timeout);
    expect(databasePoolContext(timeout)).toMatchObject({
      name: "rakazo-keys",
      max: 2,
      total: 2,
      idle: 0,
      waiting: 1,
      waitMs: 10_000,
    });
    const warnings = sink.events.filter((event) => event.message === "db.pool.checkout_timeout");
    expect(warnings).toMatchObject([{ "db.pool.name": "rakazo-keys", "db.pool.wait_ms": 10_000 }]);
  });

  it("logs nothing and attaches nothing for a successful checkout or another failure", async () => {
    const sink = createTestSink();
    installLogger(createLogger({ service: "rakazo-api", sinks: [sink], level: "debug" }));
    const other = new Error("connection refused by the server");
    const outcomes: Array<Error | undefined> = [undefined, other];
    const pool = {
      options: { max: 4 },
      totalCount: 1,
      idleCount: 0,
      waitingCount: 0,
      connect: () => (outcomes.shift() ? Promise.reject(other) : Promise.resolve({} as PoolClient)),
    } as unknown as Pool;
    installSaturationReport(pool, "rakazo-api", () => 0);

    const client = await pool.connect();
    const failure = await pool.connect().then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(client).toEqual({});
    expect(failure).toBe(other);
    expect(databasePoolContext(other)).toBeUndefined();
    expect(sink.events.some((event) => event.message === "db.pool.checkout_timeout")).toBe(false);
  });

  it.each([
    ["P2024", "Timed out fetching a new connection from the connection pool."],
    ["P2039", "Database error. Code: `P2039`."],
  ])(
    "finds the context through a driverAdapterError-shaped wrapper (%s)",
    async (code, message) => {
      const timeout = new Error("timeout exceeded when trying to connect");
      const pool = {
        options: { max: 4 },
        totalCount: 4,
        idleCount: 0,
        waitingCount: 1,
        connect: () => Promise.reject(timeout),
      } as unknown as Pool;
      installSaturationReport(pool, "rakazo-api", () => 0);
      await pool.connect().catch(() => undefined);

      const wrapped = Object.assign(new Error(message), {
        code,
        meta: { driverAdapterError: timeout },
      });
      expect(databasePoolContext(wrapped)).toMatchObject({ name: "rakazo-api", max: 4 });
      const aggregate = new AggregateError([timeout], "connections failed");
      expect(databasePoolContext(aggregate)).toMatchObject({ name: "rakazo-api", max: 4 });
      expect(databasePoolContext({ errors: [timeout] })).toMatchObject({ name: "rakazo-api" });
    },
  );

  it("throttles the checkout timeout warning to one per interval per pool", async () => {
    const sink = createTestSink();
    installLogger(createLogger({ service: "rakazo-api", sinks: [sink], level: "debug" }));
    let clock = 0;
    const timeouts: Error[] = [];
    const pool = {
      options: { max: 4 },
      totalCount: 4,
      idleCount: 0,
      waitingCount: 2,
      connect: () => {
        clock += 1_000;
        const timeout = new Error("timeout exceeded when trying to connect");
        timeouts.push(timeout);
        return Promise.reject(timeout);
      },
    } as unknown as Pool;
    installSaturationReport(pool, "rakazo-api", () => clock);
    const failTimes = async (count: number) => {
      for (let i = 0; i < count; i += 1) await pool.connect().catch(() => undefined);
    };
    const timeoutWarnings = () =>
      sink.events.filter((event) => event.message === "db.pool.checkout_timeout");

    await failTimes(5);

    expect(timeoutWarnings()).toMatchObject([
      { "db.pool.name": "rakazo-api", "db.pool.wait_ms": 1_000 },
    ]);
    expect(databasePoolContext(timeouts[4])).toMatchObject({
      name: "rakazo-api",
      waitMs: 1_000,
    });

    clock += 10_000;
    await failTimes(1);

    expect(timeoutWarnings()).toHaveLength(2);
    expect(databasePoolContext(timeouts[5])).toMatchObject({ name: "rakazo-api" });
  });

  it("finds the pool context through a cause chain", async () => {
    const timeout = new Error("timeout exceeded when trying to connect");
    const pool = {
      options: { max: 4 },
      totalCount: 4,
      idleCount: 0,
      waitingCount: 0,
      connect: () => Promise.reject(timeout),
    } as unknown as Pool;
    installSaturationReport(pool, "rakazo-api", () => 0);
    await pool.connect().catch(() => undefined);

    const wrapped = new Error("job failed", { cause: timeout });
    expect(databasePoolContext(wrapped)).toMatchObject({ name: "rakazo-api", max: 4 });
    expect(databasePoolContext(new Error("unrelated"))).toBeUndefined();
    expect(databasePoolContext(undefined)).toBeUndefined();
  });
});
