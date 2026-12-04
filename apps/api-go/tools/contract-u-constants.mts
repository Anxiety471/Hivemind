/**
 * Lane U: the conditional constants — procedures TypeScript answers with a constant, or a fixed
 * refusal, only while a feature is off (internal/procedures/conditional):
 *
 *   analytics.screen                          {ok:true} while no analytics client exists
 *   cloudComputers.list                       null while billing is off
 *   billing.* (12), cloudComputers.setSize    NOT_FOUND "Billing is not enabled" while billing is off
 *   paymentWallet.connect                     NOT_FOUND while no payment wallet provider exists
 *   notifications.followWorkActivity          {following:false} while no Live Activity key exists
 *   notifications.registerWorkActivityStarts  {ok:true} while it does not
 *
 * Every procedure is routed `go` below (a case whose procedure is not routed silently compares
 * TypeScript with TypeScript) and the harness asserts the exact served_by:go count per case:
 * `declines: false` for the deployment these procedures answer, `declines: true` for the
 * CONTRACT_BILLING=1 variants, where TypeScript has the billing emulator and answers for real, so
 * Go must hand every billing request back. The `slack` variants (CONTRACT_SLACK=1) prove another
 * feature's switch changes nothing for the procedures that do not read it.
 *
 * Every input schema is probed with what a hand parser gets wrong: a present `null` on each optional
 * key, the bound of every length and enum, an unknown key under `.strict()`, and bodies that are not
 * objects at all.
 */
import type { Case } from "./contract.mts";
import { RawJSON } from "./contract-q-leftovers.mts";

/** Route entries for every Lane U conditional constant; contract.mts spreads them into the route table. */
export const U_CONSTANT_ROUTES: Record<string, { mode: "go"; readOnly: true }> = Object.fromEntries(
  [
    "analytics.screen",
    "cloudComputers.list",
    "cloudComputers.setSize",
    "billing.selectFunding",
    "billing.purchaseCredits",
    "billing.setMonthlyCredits",
    "billing.status",
    "billing.computerUsage",
    "billing.refresh",
    "billing.checkout",
    "billing.portal",
    "billing.endTrial",
    "billing.switchToYearly",
    "billing.changeTier",
    "billing.claimReferral",
    "paymentWallet.connect",
    "notifications.followWorkActivity",
    "notifications.registerWorkActivityStarts",
  ].map((procedure) => [procedure, { mode: "go" as const, readOnly: true as const }]),
);

const SCREENS = [
  "home",
  "chat",
  "onboarding",
  "settings",
  "integrations",
  "artifacts",
  "board",
  "computer",
  "search",
  "bot_profile",
  "routine",
  "new_bot",
  "plans",
];
const SURFACES = ["web", "desktop", "ios", "android"];
const PLAN_LAYOUTS = ["cards", "tiers"];
const INTERVALS = ["month", "year"];
const TIERS = ["standard", "pro", "max"];
const SIZES = ["standard", "large", "xlarge"];
const AMOUNTS = [2000, 3000, 5000, 10000, 20000];
/** Amounts the union refuses: the retired ones, near misses and every other JSON type. */
const BAD_AMOUNTS: Array<[string, unknown]> = [
  ["retired-1000", 1000],
  ["retired-50000", 50000],
  ["zero", 0],
  ["negative", -2000],
  ["fraction", 2000.5],
  ["string", "2000"],
  ["null", null],
  ["array", [2000]],
  ["object", {}],
  ["boolean", true],
];

/** A body that is not an object: every object schema refuses these, the optional ones accept none. */
const NOT_OBJECTS: Array<[string, unknown]> = [
  ["null", null],
  ["number", 1],
  ["string", "x"],
  ["boolean", true],
  ["array", []],
  ["array-of-object", [{}]],
];

const hex = (length: number, digit = "a") => digit.repeat(length);

function builder(extra: Partial<Case> = {}) {
  return (procedure: string, name: string, input: unknown, more: Partial<Case> = {}): Case => ({
    name: `u-${procedure.replace(/\./g, "-")}-${name}`,
    procedure,
    input,
    declines: false,
    ...extra,
    ...more,
  });
}

export function uConstantCases(): Case[] {
  const make = builder();
  const cases: Case[] = [];
  const add = (procedure: string, name: string, input: unknown, more: Partial<Case> = {}) =>
    cases.push(make(procedure, name, input, more));
  const anonymous = (procedure: string, input: unknown) =>
    add(procedure, "anonymous", input, { anonymous: true });
  const notObjects = (procedure: string) => {
    for (const [label, body] of NOT_OBJECTS) add(procedure, `body-${label}`, body);
  };

  // analytics.screen: a strict object, answered {ok:true} without an analytics client.
  {
    const p = "analytics.screen";
    for (const screen of SCREENS) add(p, `screen-${screen}`, { screen, surface: "web" });
    for (const surface of SURFACES) add(p, `surface-${surface}`, { screen: "home", surface });
    for (const layout of PLAN_LAYOUTS)
      add(p, `layout-${layout}`, { screen: "plans", surface: "web", planLayout: layout });
    add(p, "layout-on-another-screen", { screen: "home", surface: "ios", planLayout: "tiers" });
    add(p, "layout-null", { screen: "plans", surface: "web", planLayout: null });
    add(p, "layout-bad", { screen: "plans", surface: "web", planLayout: "grid" });
    add(p, "layout-number", { screen: "plans", surface: "web", planLayout: 1 });
    add(p, "screen-bad", { screen: "nowhere", surface: "web" });
    add(p, "screen-case", { screen: "Home", surface: "web" });
    add(p, "screen-null", { screen: null, surface: "web" });
    add(p, "screen-number", { screen: 1, surface: "web" });
    add(p, "screen-missing", { surface: "web" });
    add(p, "surface-bad", { screen: "home", surface: "tv" });
    add(p, "surface-null", { screen: "home", surface: null });
    add(p, "surface-missing", { screen: "home" });
    add(p, "both-missing", {});
    add(p, "both-bad", { screen: 5, surface: [] });
    add(p, "unknown-key", { screen: "home", surface: "web", extra: 1 });
    add(p, "unknown-keys", { screen: "home", surface: "web", a: 1, b: null, c: [] });
    add(p, "unknown-key-with-bad-screen", { screen: "x", surface: "web", extra: 1 });
    add(p, "unknown-key-alone", { extra: 1 });
    add(p, "planlayout-misspelled", { screen: "plans", surface: "web", planlayout: "tiers" });
    add(p, "proto-key", new RawJSON('{"screen":"home","surface":"web","__proto__":1}'));
    add(p, "proto-key-object", new RawJSON('{"screen":"home","surface":"web","__proto__":{"x":1}}'));
    add(p, "constructor-key", new RawJSON('{"screen":"home","surface":"web","constructor":1}'));
    add(p, "duplicate-key", new RawJSON('{"screen":"nope","surface":"web","screen":"home"}'));
    add(p, "infinity-screen", new RawJSON('{"screen":1e400,"surface":"web"}'));
    add(p, "no-input", undefined);
    notObjects(p);
    anonymous(p, { screen: "home", surface: "web" });
  }

  // cloudComputers.list: no input schema, so any body is accepted; null without billing.
  {
    const p = "cloudComputers.list";
    add(p, "no-input", undefined);
    add(p, "empty", {});
    add(p, "ignores-input", { anything: [1, null] });
    for (const [label, body] of NOT_OBJECTS) add(p, `ignores-${label}`, body);
    anonymous(p, undefined);
  }

  // cloudComputers.setSize: a computer id and one of the three sizes, then NOT_FOUND.
  {
    const p = "cloudComputers.setSize";
    for (const size of SIZES) add(p, `size-${size}`, { computerId: "computer-1", size });
    add(p, "size-bad", { computerId: "computer-1", size: "huge" });
    add(p, "size-case", { computerId: "computer-1", size: "Large" });
    add(p, "size-null", { computerId: "computer-1", size: null });
    add(p, "size-missing", { computerId: "computer-1" });
    add(p, "id-empty", { computerId: "", size: "large" });
    add(p, "id-one", { computerId: "x", size: "large" });
    add(p, "id-null", { computerId: null, size: "large" });
    add(p, "id-number", { computerId: 1, size: "large" });
    add(p, "id-missing", { size: "large" });
    add(p, "id-long", { computerId: "c".repeat(500), size: "large" });
    add(p, "both-wrong", { computerId: [], size: 3 });
    add(p, "empty", {});
    add(p, "unknown-key-is-ignored", { computerId: "computer-1", size: "large", extra: 1 });
    add(p, "no-input", undefined);
    notObjects(p);
    anonymous(p, { computerId: "computer-1", size: "large" });
  }

  // billing.selectFunding.
  {
    const p = "billing.selectFunding";
    for (const funding of ["byok", "credits"]) {
      add(p, `funding-${funding}`, { funding });
      add(p, `funding-${funding}-mobile`, { funding, client: "mobile" });
    }
    for (const interval of INTERVALS) add(p, `interval-${interval}`, { funding: "byok", interval });
    for (const tier of TIERS) add(p, `tier-${tier}`, { funding: "byok", tier });
    add(p, "all-fields", { funding: "byok", client: "mobile", interval: "year", tier: "max" });
    add(p, "funding-bad", { funding: "free" });
    add(p, "funding-case", { funding: "BYOK" });
    add(p, "funding-null", { funding: null });
    add(p, "funding-missing", {});
    add(p, "client-bad", { funding: "byok", client: "web" });
    add(p, "client-null", { funding: "byok", client: null });
    add(p, "interval-bad", { funding: "byok", interval: "week" });
    add(p, "interval-null", { funding: "byok", interval: null });
    add(p, "tier-bad", { funding: "byok", tier: "free" });
    add(p, "tier-null", { funding: "byok", tier: null });
    add(p, "all-wrong", { funding: 1, client: 2, interval: 3, tier: 4 });
    add(p, "unknown-key-is-ignored", { funding: "byok", extra: 1 });
    add(p, "no-input", undefined);
    notObjects(p);
    anonymous(p, { funding: "byok" });
  }

  // billing.purchaseCredits and billing.setMonthlyCredits: a union of five amounts.
  {
    const p = "billing.purchaseCredits";
    for (const amountCents of AMOUNTS) add(p, `amount-${amountCents}`, { amountCents, monthly: false });
    add(p, "monthly-true", { amountCents: 2000, monthly: true });
    add(p, "client-mobile", { amountCents: 2000, monthly: false, client: "mobile" });
    add(p, "client-bad", { amountCents: 2000, monthly: false, client: "web" });
    add(p, "client-null", { amountCents: 2000, monthly: false, client: null });
    for (const [label, amountCents] of BAD_AMOUNTS)
      add(p, `amount-${label}`, { amountCents, monthly: false });
    add(p, "amount-float-spelling", new RawJSON('{"amountCents":2e3,"monthly":false}'));
    add(p, "amount-trailing-zero", new RawJSON('{"amountCents":2000.0,"monthly":true}'));
    add(p, "amount-infinity", new RawJSON('{"amountCents":1e400,"monthly":false}'));
    add(p, "amount-missing", { monthly: false });
    add(p, "monthly-missing", { amountCents: 2000 });
    add(p, "monthly-string", { amountCents: 2000, monthly: "true" });
    add(p, "monthly-null", { amountCents: 2000, monthly: null });
    add(p, "both-wrong", { amountCents: "x", monthly: 1, client: 2 });
    add(p, "empty", {});
    add(p, "no-input", undefined);
    notObjects(p);
    anonymous(p, { amountCents: 2000, monthly: false });
  }
  {
    const p = "billing.setMonthlyCredits";
    for (const amountCents of AMOUNTS) add(p, `amount-${amountCents}`, { amountCents });
    for (const [label, amountCents] of BAD_AMOUNTS) add(p, `amount-${label}`, { amountCents });
    add(p, "amount-float-spelling", new RawJSON('{"amountCents":3e3}'));
    add(p, "amount-negative-infinity", new RawJSON('{"amountCents":-1e400}'));
    add(p, "missing", {});
    add(p, "unknown-key-is-ignored", { amountCents: 3000, extra: 1 });
    add(p, "no-input", undefined);
    notObjects(p);
    anonymous(p, { amountCents: 3000 });
  }

  // billing.status: an optional object with an optional referral code of 1 to 64 characters.
  {
    const p = "billing.status";
    add(p, "no-input", undefined);
    add(p, "empty", {});
    add(p, "unknown-key-is-ignored", { extra: 1 });
    for (const length of [1, 63, 64, 65])
      add(p, `code-${length}`, { referralCode: "r".repeat(length) });
    add(p, "code-empty", { referralCode: "" });
    add(p, "code-null", { referralCode: null });
    add(p, "code-number", { referralCode: 1 });
    add(p, "code-array", { referralCode: ["a"] });
    add(p, "code-spaces", { referralCode: "   " });
    add(p, "code-astral", { referralCode: "\u{1f600}".repeat(64) });
    add(p, "code-astral-over", { referralCode: "\u{1f600}".repeat(65) });
    for (const [label, body] of NOT_OBJECTS) add(p, `body-${label}`, body);
    anonymous(p, undefined);
  }

  // billing.checkout and billing.portal: optional objects.
  {
    const p = "billing.checkout";
    add(p, "no-input", undefined);
    add(p, "empty", {});
    add(p, "client-mobile", { client: "mobile" });
    for (const interval of INTERVALS) add(p, `interval-${interval}`, { interval });
    for (const tier of TIERS) add(p, `tier-${tier}`, { tier });
    add(p, "all-fields", { client: "mobile", interval: "year", tier: "pro" });
    add(p, "client-bad", { client: "web" });
    add(p, "client-null", { client: null });
    add(p, "interval-bad", { interval: "day" });
    add(p, "interval-null", { interval: null });
    add(p, "tier-bad", { tier: "enterprise" });
    add(p, "tier-null", { tier: null });
    add(p, "all-wrong", { client: 1, interval: 2, tier: 3 });
    add(p, "unknown-key-is-ignored", { extra: 1 });
    for (const [label, body] of NOT_OBJECTS) add(p, `body-${label}`, body);
    anonymous(p, undefined);
  }
  {
    const p = "billing.portal";
    add(p, "no-input", undefined);
    add(p, "empty", {});
    add(p, "client-mobile", { client: "mobile" });
    add(p, "client-bad", { client: "web" });
    add(p, "client-null", { client: null });
    add(p, "client-number", { client: 1 });
    add(p, "unknown-key-is-ignored", { extra: 1 });
    for (const [label, body] of NOT_OBJECTS) add(p, `body-${label}`, body);
    anonymous(p, undefined);
  }

  // billing.changeTier and billing.claimReferral.
  {
    const p = "billing.changeTier";
    for (const tier of TIERS) add(p, `tier-${tier}`, { tier });
    add(p, "tier-bad", { tier: "free" });
    add(p, "tier-case", { tier: "Pro" });
    add(p, "tier-null", { tier: null });
    add(p, "tier-number", { tier: 1 });
    add(p, "missing", {});
    add(p, "unknown-key-is-ignored", { tier: "pro", extra: 1 });
    add(p, "no-input", undefined);
    notObjects(p);
    anonymous(p, { tier: "pro" });
  }
  {
    const p = "billing.claimReferral";
    for (const length of [0, 1, 63, 64, 65]) add(p, `code-${length}`, { code: "c".repeat(length) });
    add(p, "code-null", { code: null });
    add(p, "code-number", { code: 1 });
    add(p, "code-array", { code: ["a"] });
    add(p, "code-spaces", { code: "   " });
    add(p, "code-astral", { code: "\u{1f600}".repeat(64) });
    add(p, "code-astral-over", { code: "\u{1f600}".repeat(65) });
    add(p, "missing", {});
    add(p, "unknown-key-is-ignored", { code: "abc", extra: 1 });
    add(p, "no-input", undefined);
    notObjects(p);
    anonymous(p, { code: "abc" });
  }

  // billing.computerUsage, refresh, endTrial, switchToYearly: no input schema; any body is accepted.
  for (const p of [
    "billing.computerUsage",
    "billing.refresh",
    "billing.endTrial",
    "billing.switchToYearly",
  ]) {
    add(p, "no-input", undefined);
    add(p, "empty", {});
    add(p, "ignores-input", { anything: [1, null] });
    for (const [label, body] of NOT_OBJECTS) add(p, `ignores-${label}`, body);
    anonymous(p, undefined);
  }

  // paymentWallet.connect: no input schema; NOT_FOUND "Not Found" while no provider exists.
  {
    const p = "paymentWallet.connect";
    add(p, "no-input", undefined);
    add(p, "empty", {});
    add(p, "ignores-input", { anything: [1, null] });
    for (const [label, body] of NOT_OBJECTS) add(p, `ignores-${label}`, body);
    anonymous(p, undefined);
  }

  // The two Live Activity procedures: input parse, then the session check, then the constant.
  const tokens: Array<[string, string]> = [
    ["63", hex(63)],
    ["64", hex(64)],
    ["65", hex(65)],
    ["200", hex(200)],
    ["201", hex(201)],
    ["511", hex(511)],
    ["512", hex(512)],
    ["513", hex(513)],
    ["64-upper", hex(64, "F")],
    ["64-mixed", "0123456789abcdefABCDEF".repeat(3)],
    ["512-mixed", "0123456789abcdefABCDEF".repeat(24).slice(0, 512)],
    ["64-with-g", `${hex(63)}g`],
    ["64-trailing-newline", `${hex(64)}\n`],
    ["64-leading-space", ` ${hex(64)}`],
    ["64-trailing-space", `${hex(64)} `],
    ["64-inner-space", `${hex(32)} ${hex(31)}`],
    ["64-arabic-digit", `${hex(63)}\u0663`],
    ["64-fullwidth", `${hex(63)}\uff41`],
    ["64-dashes", "ab-".repeat(30)],
    ["empty", ""],
    ["one", "a"],
    ["0x-prefix", `0x${hex(64)}`],
    ["base64", "QUJD".repeat(24)],
  ];
  for (const [p, requiredToken] of [
    ["notifications.followWorkActivity", false],
    ["notifications.registerWorkActivityStarts", true],
  ] as const) {
    for (const [label, token] of tokens) add(p, `token-${label}`, { token });
    add(p, "token-null", { token: null });
    add(p, "token-number", { token: 1 });
    add(p, "token-array", { token: [hex(64)] });
    add(p, "token-object", { token: { token: hex(64) } });
    add(p, "token-true", { token: true });
    add(p, "unknown-key-is-ignored", { token: hex(64), extra: 1 });
    add(p, "unknown-key-only", { extra: 1 });
    add(p, "empty", {});
    add(p, "duplicate-key", new RawJSON(`{"token":"${hex(63)}","token":"${hex(64)}"}`));
    add(p, "proto-key", new RawJSON(`{"token":"${hex(64)}","__proto__":1}`));
    add(p, "no-input", undefined);
    notObjects(p);
    anonymous(p, { token: hex(64) });
    if (!requiredToken) add(p, "anonymous-no-token", {}, { anonymous: true });
  }

  // CONTRACT_BILLING=1: TypeScript has the billing emulator and answers for real; Go must decline
  // every request that depends on billing, bad inputs included (TypeScript words those itself).
  {
    const billing = builder({ billing: true, declines: true });
    const addBilling = (procedure: string, name: string, input: unknown, more: Partial<Case> = {}) =>
      cases.push(billing(procedure, `billing-${name}`, input, more));
    addBilling("cloudComputers.list", "no-input", undefined);
    addBilling("cloudComputers.list", "ignores-input", { anything: [1, null] });
    addBilling("cloudComputers.setSize", "valid", { computerId: "computer-1", size: "large" });
    addBilling("cloudComputers.setSize", "bad-size", { computerId: "computer-1", size: "huge" });
    addBilling("cloudComputers.setSize", "no-input", undefined);
    // billing.selectFunding byok, billing.status (valid), billing.refresh and billing.checkout (valid)
    // are left out: the emulator hands each call a fresh customer id or referral code, so two
    // TypeScript answers to the same request never match (the decline itself is what the rest prove).
    addBilling("billing.selectFunding", "credits", { funding: "credits", client: "mobile" });
    addBilling("billing.selectFunding", "bad", { funding: "free" });
    addBilling("billing.purchaseCredits", "valid", { amountCents: 2000, monthly: false });
    addBilling("billing.purchaseCredits", "bad", { amountCents: 1, monthly: false });
    addBilling("billing.setMonthlyCredits", "valid", { amountCents: 3000 });
    addBilling("billing.setMonthlyCredits", "bad", { amountCents: "3000" });
    addBilling("billing.status", "bad-code", { referralCode: "" });
    addBilling("billing.computerUsage", "no-input", undefined);
    addBilling("billing.checkout", "bad", { client: "web" });
    addBilling("billing.portal", "no-input", undefined);
    addBilling("billing.portal", "bad", { client: "web" });
    addBilling("billing.endTrial", "no-input", undefined);
    addBilling("billing.switchToYearly", "no-input", undefined);
    addBilling("billing.changeTier", "valid", { tier: "pro" });
    addBilling("billing.changeTier", "bad", { tier: "free" });
    addBilling("billing.claimReferral", "valid", { code: "invite-1" });
    for (const length of [0, 1, 64, 65])
      addBilling("billing.claimReferral", `code-${length}`, { code: "c".repeat(length) });
    addBilling("billing.claimReferral", "no-input", undefined);
  }

  // CONTRACT_SLACK=1: Slack workspace installs are configured on both sides, which changes what
  // messaging.* answers and nothing these procedures read.
  {
    const slack = builder({ slack: true, declines: false });
    const addSlack = (procedure: string, name: string, input: unknown, more: Partial<Case> = {}) =>
      cases.push(slack(procedure, `slack-${name}`, input, more));
    addSlack("cloudComputers.list", "no-input", undefined);
    addSlack("cloudComputers.list", "anonymous", undefined, { anonymous: true });
    addSlack("analytics.screen", "valid", { screen: "home", surface: "web" });
    addSlack("analytics.screen", "layout", { screen: "plans", surface: "ios", planLayout: "tiers" });
    addSlack("analytics.screen", "bad", { screen: "nowhere", surface: "web" });
    addSlack("analytics.screen", "unknown-key", { screen: "home", surface: "web", extra: 1 });
    addSlack("billing.status", "no-input", undefined);
    addSlack("billing.claimReferral", "valid", { code: "invite-1" });
    addSlack("billing.claimReferral", "bad", { code: "" });
    addSlack("paymentWallet.connect", "no-input", undefined);
    addSlack("notifications.followWorkActivity", "token", { token: hex(64) });
    addSlack("notifications.registerWorkActivityStarts", "token", { token: hex(64) });
  }

  return cases;
}
