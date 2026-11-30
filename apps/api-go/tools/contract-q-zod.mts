/**
 * Parsers that name a value in a type issue ("received Infinity", "received number") the way
 * zod's parsedType does. A body written as JSON text (RawJSON) reaches both sides verbatim, which
 * a JavaScript value cannot: 1e400 stringifies to null, and JSON.parse reads it as Infinity.
 *
 * The cases are refusals, decided before any database read, so none needs a seed beyond the board
 * lab the ticket procedures check first. Every procedure is already routed `go` in contract.mts
 * (the harness asserts the exact served_by:go count per case).
 */
import type { Case } from "./contract.mts";
import { RawJSON } from "./contract-q-leftovers.mts";

type System = any;

export function zodReceivedCases(system: System): Case[] {
  const raw = (text: string) => new RawJSON(text);
  const withLab = async (seeded: { userId: string }) => {
    await system.user.update({ where: { id: seeded.userId }, data: { labs: ["board"] } });
  };
  const cases: Case[] = [];
  const add = (procedure: string, label: string, input: unknown, extra: Partial<Case> = {}) => {
    cases.push({ name: `zr-${procedure.replace(".", "-")}-${label}`, procedure, input, ...extra });
  };

  // pages.*: a private type-name helper used to answer "number" for every number.
  for (const [label, text] of [
    ["query-infinity", '{"query":1e400}'],
    ["botId-negative-infinity", '{"botId":-1e400}'],
    ["groupId-infinity", '{"groupId":1e400}'],
    ["cursor-infinity", '{"cursor":1e400}'],
    ["limit-infinity", '{"limit":1e400}'],
    ["limit-negative-infinity", '{"limit":-1e400}'],
    ["query-finite-number", '{"query":1e300}'],
    ["root-infinity", "1e400"],
    ["root-negative-infinity", "-1e400"],
    ["root-array", "[1e400]"],
  ] as const)
    add("pages.list", label, raw(text));
  for (const [label, text] of [
    ["pageId-infinity", '{"pageId":1e400}'],
    ["pageId-negative-infinity", '{"pageId":-1e400}'],
    ["link-infinity", '{"pageId":"p","link":1e400}'],
    ["version-infinity", '{"pageId":"p","version":1e400}'],
    ["version-negative-infinity", '{"pageId":"p","version":-1e400}'],
    ["root-infinity", "1e400"],
  ] as const)
    add("pages.get", label, raw(text));
  for (const [label, text] of [
    ["pageId-infinity", '{"pageId":1e400,"title":"t"}'],
    ["title-infinity", '{"pageId":"p","title":-1e400}'],
    ["root-infinity", "1e400"],
  ] as const)
    add("pages.rename", label, raw(text));
  for (const [label, text] of [
    ["pageId-infinity", '{"pageId":1e400,"pinned":true}'],
    ["pinned-infinity", '{"pageId":"p","pinned":1e400}'],
    ["root-infinity", "1e400"],
  ] as const)
    add("pages.pin", label, raw(text));
  for (const [label, text] of [
    ["pageId-infinity", '{"pageId":1e400}'],
    ["root-infinity", "1e400"],
  ] as const)
    add("pages.remove", label, raw(text));
  for (const [label, text] of [
    ["pageId-infinity", '{"pageId":1e400,"visibility":"private"}'],
    ["visibility-infinity", '{"pageId":"p","visibility":1e400}'],
    ["root-infinity", "1e400"],
  ] as const)
    add("pages.setVisibility", label, raw(text));

  // trustedLinkSites.remove: json.Unmarshal refused 1e400 as "Malformed request.".
  for (const [label, text] of [
    ["site-infinity", '{"site":1e400}'],
    ["site-negative-infinity", '{"site":-1e400}'],
    ["site-finite-number", '{"site":1e300}'],
    ["root-infinity", "1e400"],
    ["root-negative-infinity", "-1e400"],
    ["root-array", "[1e400]"],
  ] as const)
    add("trustedLinkSites.remove", label, raw(text));
  add("trustedLinkSites.remove", "site-number", { site: 1 });
  add("trustedLinkSites.remove", "site-null", { site: null });
  add("trustedLinkSites.remove", "empty", {});
  add("trustedLinkSites.remove", "no-input", undefined);
  add("trustedLinkSites.remove", "site-too-long", { site: "x".repeat(254) });
  add("trustedLinkSites.remove", "site-empty", { site: "" });
  add("trustedLinkSites.remove", "extra-key", { site: "example.com", more: 1 });

  // tickets.create|update: `received` was Go's %T ("json.Number", "bool", "[]interface {}") and the
  // issue lacked `expected`.
  for (const [label, text] of [
    ["decision-infinity", '{"title":"t","decision":1e400}'],
    ["decision-negative-infinity", '{"title":"t","decision":-1e400}'],
    ["decision-number", '{"title":"t","decision":1}'],
    ["decision-true", '{"title":"t","decision":true}'],
    ["decision-false", '{"title":"t","decision":false}'],
    ["decision-string", '{"title":"t","decision":"x"}'],
    ["decision-array", '{"title":"t","decision":[]}'],
    ["decision-array-of-infinity", '{"title":"t","decision":[1e400]}'],
  ] as const)
    add("tickets.create", label, raw(text), { seed: withLab });
  for (const [label, text] of [
    ["decision-infinity", '{"id":"t1","decision":1e400}'],
    ["decision-negative-infinity", '{"id":"t1","decision":-1e400}'],
    ["decision-number", '{"id":"t1","decision":1}'],
    ["decision-true", '{"id":"t1","decision":true}'],
    ["decision-array", '{"id":"t1","decision":[1]}'],
    ["decision-string", '{"id":"t1","decision":"x"}'],
  ] as const)
    add("tickets.update", label, raw(text), { seed: withLab });
  return cases;
}
