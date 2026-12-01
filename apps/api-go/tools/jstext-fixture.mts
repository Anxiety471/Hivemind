/**
 * Fixture for internal/jstext: what JavaScript's String.prototype.toLowerCase and trim do, and the
 * two Unicode properties the capital-sigma rule (Final_Sigma) reads.
 *
 * - `lower`: every code point whose toLowerCase differs from itself; Go checks these and that all
 *   others are fixed.
 * - `space`: every code point trim removes (a lone code point trims to the empty string).
 * - `cased`, `ignorable`: how the capital-sigma rule classifies each code point, read from the rule
 *   itself by two probes (see classOf below): cased, case-ignorable, or neither. Ranges, inclusive.
 * - `contexts`: lower-cased sequences around capital sigmas, built from a sample of the characters
 *   that matter (sigma forms, U+0345, marks, astral letters, line separators).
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

const SIGMA = "\u03a3";
const FINAL = "\u03c2";
const finalSigma = (text: string) => text.toLowerCase().endsWith(FINAL);
// The two probes the sigma rule answers, for one code point c:
//   before(c) = c + "Σ" ends final: the nearest non-case-ignorable character before the sigma is
//               c, and it is cased.
//   skipped(c) = "A" + c + "Σ" ends final: c is skipped as case-ignorable and the cased A before it
//               is what the sigma sees.
// (true, true) is cased; (false, false) is neither; (false, true) is case-ignorable. A character
// that is both cased and case-ignorable reads as case-ignorable here, which is how the rule uses it.
const classOf = (cp: number): 0 | 1 | 2 => {
  const c = String.fromCodePoint(cp);
  if (finalSigma(c + SIGMA)) return 1;
  return finalSigma("A" + c + SIGMA) ? 2 : 0;
};
const ranges = (want: 1 | 2): [number, number][] => {
  const out: [number, number][] = [];
  for (let cp = 0; cp <= 0x10ffff; cp += 1) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    if (classOf(cp) !== want) continue;
    const last = out[out.length - 1];
    if (last && last[1] === cp - 1) last[1] = cp;
    else out.push([cp, cp]);
  }
  return out;
};

const sample: number[] = [];
for (const cp of [0x41, 0x61, 0x130, 0x131, 0x3a3, 0x3c2, 0x3c3, 0x345, 0x301, 0x300, 0x27, 0x2e, 0x3a,
  0xb7, 0x387, 0x55f, 0x5f4, 0x2018, 0x2024, 0xfe13, 0xff0e, 0x31, 0x30, 0x20, 0xa0, 0x2028, 0x200d,
  0xad, 0x200b, 0x10400, 0x10428, 0x1f600, 0x5d0, 0x627, 0x903, 0x94d, 0x16ee]) sample.push(cp);
for (let cp = 0x2000; cp <= 0x200a; cp += 1) sample.push(cp);
const contexts: [string, string][] = [];
for (const cp of sample) {
  const c = String.fromCodePoint(cp);
  for (const template of [`${SIGMA}${c}`, `A${c}${SIGMA}`, `A${c}${SIGMA}a`, `${SIGMA}${c}${SIGMA}`, `a${c}${SIGMA}B`]) {
    contexts.push([template, template.toLowerCase()]);
  }
}

process.stdout.write(
  `${JSON.stringify({ lower, space, cased: ranges(1), ignorable: ranges(2), contexts })}\n`,
);
