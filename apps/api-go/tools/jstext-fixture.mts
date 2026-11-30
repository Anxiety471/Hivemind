/**
 * Fixture for internal/jstext: what JavaScript's String.prototype.toLowerCase and trim do.
 *
 * - `lower`: every code point whose toLowerCase differs from itself; Go checks these and that all
 *   others are fixed.
 * - `space`: every code point trim removes (a lone code point trims to the empty string).
 *
 * Regenerate: node_modules/.bin/tsx apps/api-go/tools/jstext-fixture.mts > apps/api-go/internal/jstext/testdata/fixture.json
 */
const lower: [number, string][] = [];
const space: number[] = [];
for (let cp = 0; cp <= 0x10ffff; cp += 1) {
  if (cp >= 0xd800 && cp <= 0xdfff) continue;
  const s = String.fromCodePoint(cp);
  const l = s.toLowerCase();
  if (l !== s) lower.push([cp, l]);
  if (s.trim() === "") space.push(cp);
}
process.stdout.write(`${JSON.stringify({ lower, space })}\n`);
