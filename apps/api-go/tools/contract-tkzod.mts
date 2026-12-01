/**
 * tickets.create|update and the pages strings: the shapes this branch brought to zod's wording.
 *
 * - The decision superRefine raises its two issues (options, then recommended), and only an
 *   aborting issue (a wrong type, an array past its cap) stops it.
 * - A length check still runs on a value that is not an array: a string, or an object with a
 *   "length" key, including one whose length overflows a double.
 * - The object's own refine (one owner) runs beside a failed field unless that field aborted: a
 *   wrong type, an array past its cap, or a link or repository its normalizer refused.
 * - .length(n) compares with ===: an object whose "length" only reads as n is not n.
 *
 * Every procedure is already routed `go` in contract.mts; the harness asserts served_by:go per case.
 */
import type { Case } from "./contract.mts";
import { RawJSON } from "./contract-q-leftovers.mts";

type System = any;

export function ticketZodCases(system: System): Case[] {
  const raw = (text: string) => new RawJSON(text);
  const withLab = async (seeded: { userId: string }) => {
    await system.user.update({ where: { id: seeded.userId }, data: { labs: ["board"] } });
  };
  const cases: Case[] = [];
  const add = (procedure: string, label: string, input: unknown, extra: Partial<Case> = {}) => {
    cases.push({ name: `tz-${procedure.replace(".", "-")}-${label}`, procedure, input, ...extra });
  };
  for (const procedure of ["tickets.create", "tickets.update"] as const) {
    const base = procedure === "tickets.create" ? '"title":"t"' : '"id":"t1"';
    const body = (fields: string) => raw(`{${base}${fields}}`);
    const dec = (o: string) => body(`,"decision":${o}`);
    add(procedure, "decision-recommended-mismatch", dec(`{"question":"q","options":["a","b","c"],"recommended":"x"}`), { seed: withLab });
    add(procedure, "decision-duplicate-options", dec(`{"question":"q","options":["a","A","c"],"recommended":"a"}`), { seed: withLab });
    add(procedure, "decision-both-refinements", dec(`{"question":"q","options":["a","a","c"],"recommended":"x"}`), { seed: withLab });
    add(procedure, "decision-empty-recommended", dec(`{"question":"q","options":["a","b","c"],"recommended":""}`), { seed: withLab });
    // Trim and lowercase before comparing: these three collapse to one option, and the trimmed
    // recommended matches it, so only the options issue is raised.
    add(procedure, "decision-trimmed-duplicate", dec(`{"question":" q ","options":[" a ","A","c"],"recommended":" a "}`), { seed: withLab });
    add(procedure, "decision-four-options", dec(`{"question":"q","options":["a","b","c","d"],"recommended":"a"}`), { seed: withLab });
    add(procedure, "decision-four-options-bad-item", dec(`{"question":"q","options":["a","b","c",1],"recommended":"a"}`), { seed: withLab });
    add(procedure, "decision-two-options-bad-item", dec(`{"question":"q","options":["a",1],"recommended":"a"}`), { seed: withLab });
    add(procedure, "decision-options-string", dec(`{"question":"q","options":"abc","recommended":"a"}`), { seed: withLab });
    add(procedure, "decision-options-length-object", raw(`{${base},"decision":{"question":"q","options":{"length":2},"recommended":"a"}}`), { seed: withLab });
    add(procedure, "decision-options-length-infinity", raw(`{${base},"decision":{"question":"q","options":{"length":1e400},"recommended":"a"}}`), { seed: withLab });
    add(procedure, "decision-question-infinity", raw(`{${base},"decision":{"question":1e400,"options":["a","b","c"],"recommended":"a"}}`), { seed: withLab });
    add(procedure, "workers-long-string", body(`,"workerBotIds":"${"x".repeat(21)}"`), { seed: withLab });
    add(procedure, "workers-length-object", body(`,"workerBotIds":{"length":21}`), { seed: withLab });
    add(procedure, "workers-cap", body(`,"workerBotIds":[${Array.from({ length: 21 }, () => '"b"').join(",")}]`), { seed: withLab });
    add(procedure, "pullRequests-long-string", body(`,"pullRequests":"${"x".repeat(11)}"`), { seed: withLab });
    add(procedure, "issues-long-string", body(`,"issues":"${"x".repeat(11)}"`), { seed: withLab });
    add(procedure, "both-owners-bad-title", body(`,"ownerUserId":"p","ownerBotId":"p","title":""`), { seed: withLab });
    add(procedure, "both-owners-bad-decision", body(`,"ownerUserId":"p","ownerBotId":"p","decision":{"question":"q","options":["a","b","c"],"recommended":"x"}`), { seed: withLab });
    add(procedure, "both-owners-bad-worker-type", body(`,"ownerUserId":"p","ownerBotId":"p","workerBotIds":"x"`), { seed: withLab });
    add(procedure, "both-owners-bad-worker-cap", body(`,"ownerUserId":"p","ownerBotId":"p","workerBotIds":[${Array.from({ length: 21 }, () => '"b"').join(",")}]`), { seed: withLab });
    // A link or the repository the normalizer refuses is a transform issue: it aborts the object's
    // refine, where the decision's superRefine issue does not.
    const owners = `,"ownerUserId":"p","ownerBotId":"p"`;
    add(procedure, "both-owners-bad-repository", body(`${owners},"repository":"bad"`), { seed: withLab });
    add(procedure, "both-owners-bad-pull-request", body(`${owners},"pullRequests":[{"url":"bad"}]`), { seed: withLab });
    add(procedure, "both-owners-bad-issue", body(`${owners},"issues":[{"url":"bad"}]`), { seed: withLab });
    add(procedure, "both-owners-bad-link-and-decision", body(`${owners},"repository":"bad","decision":{"question":"q","options":["a","a","c"],"recommended":"x"}`), { seed: withLab });
    add(procedure, "both-owners-bad-link-and-title", body(`${owners},"issues":[{"url":"bad"}],"title":""`), { seed: withLab });
    add(procedure, "both-owners-link-state-only", body(`${owners},"pullRequests":[{"url":"https://github.com/o/r/pull/1","state":"nope"}]`), { seed: withLab });
    // .length(3) compares with ===, so a "length" that only reads as 3 is not 3.
    add(procedure, "decision-options-length-string", raw(`{${base},"decision":{"question":"q","options":{"length":"3"},"recommended":"a"}}`), { seed: withLab });
    add(procedure, "decision-options-length-padded", raw(`{${base},"decision":{"question":"q","options":{"length":" 3 "},"recommended":"a"}}`), { seed: withLab });
    add(procedure, "decision-options-length-three", raw(`{${base},"decision":{"question":"q","options":{"length":3},"recommended":"a"}}`), { seed: withLab });
    add(procedure, "decision-options-length-null", raw(`{${base},"decision":{"question":"q","options":{"length":null},"recommended":"a"}}`), { seed: withLab });
  }
  // pages: a length that overflows a double is Infinity, not zero.
  add("pages.list", "botId-length-infinity", raw(`{"botId":{"length":1e400}}`));
  add("pages.list", "query-length-infinity", raw(`{"query":{"length":1e400}}`));
  add("pages.list", "cursor-length-negative-infinity", raw(`{"cursor":{"length":-1e400}}`));
  add("pages.get", "pageId-length-infinity", raw(`{"pageId":{"length":1e400}}`));
  add("pages.get", "link-length-infinity", raw(`{"pageId":"p","link":{"length":1e400}}`));
  return cases;
}
