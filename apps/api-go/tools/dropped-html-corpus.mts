/**
 * Differential corpus for the Go port of droppedTableHtmlText
 * (apps/api-go/internal/mdvisible/tablehtml.go): the text the web renderer keeps from raw HTML in a
 * table cell. Each line is {"name","markdown","text"}: the HTML (base64 of UTF-16LE units, so a lone
 * surrogate survives JSON) and what the real function returns (the same encoding, or null).
 *
 *   node_modules/.bin/tsx apps/api-go/tools/dropped-html-corpus.mts \
 *     > apps/api-go/internal/mdvisible/testdata/dropped-html.jsonl
 *
 * Deterministic. `--random N --seed S` replaces the generated part for a one-off wide run.
 */
import { droppedTableHtmlText } from "../../../packages/contracts/src/text/markdown-text.js";

const args = process.argv.slice(2);
const flag = (name: string, fallback: number) => {
  const at = args.indexOf(name);
  return at >= 0 ? Number(args[at + 1]) : fallback;
};
let state = flag("--seed", 0x2545f491) >>> 0 || 1;
function random() {
  state ^= state << 13;
  state >>>= 0;
  state ^= state >>> 17;
  state ^= state << 5;
  state >>>= 0;
  return state / 0x100000000;
}
const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T;

const encode = (text: string) => {
  const bytes = new Uint8Array(text.length * 2);
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    bytes[index * 2] = unit & 255;
    bytes[index * 2 + 1] = unit >> 8;
  }
  return Buffer.from(bytes).toString("base64");
};

// Every character JavaScript's \s matches, and near misses.
const SPACES = [
  "\t", "\n", "\v", "\f", "\r", " ", "\u00a0", "\u1680", "\u2000", "\u2005", "\u200a", "\u2028",
  "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff",
];
const NOT_SPACES = ["\u0085", "\u180e", "\u200b", "\u2060", "\u200c", "a", "-", "_", "!", "\0"];

const cases: Array<[string, string]> = [];
const add = (name: string, html: string) => cases.push([name, html]);

// <br: every follower, in both cases.
for (const tag of ["<br", "<BR", "<Br", "<bR"]) {
  for (const follower of ["", ">", "/", "/>", " />", " >", "\t>", "\n>", ...SPACES, ...NOT_SPACES, "x>", ">>"]) {
    add(`br/${tag}${JSON.stringify(follower)}`, `${tag}${follower}`);
    add(`br/${tag}${JSON.stringify(follower)}+tail`, `${tag}${follower}tail`);
  }
}
for (const follower of ["", "/", ">", " ", " />"]) add(`br/preceded${JSON.stringify(follower)}`, ` <br${follower}`);
// A near miss on the tag name, including characters that fold to ASCII in Go but not in JavaScript.
for (const name of ["<brr>", "<b r>", "<bR/>", "<\u212ar>", "<br\u212a>", "<im\u0261>", "<\u0131mg alt=x>", "<\u017fpan>"])
  add(`name/${name}`, name);

// <img: followers, attribute forms, alt in each quoting, case, duplicates, junk around.
for (const tag of ["<img", "<IMG", "<Img"]) {
  for (const follower of ["", ">", "/", "/>", ...SPACES, ...NOT_SPACES]) {
    add(`img/${tag}${JSON.stringify(follower)}`, `${tag}${follower}>`);
    add(`img/${tag}${JSON.stringify(follower)}+alt`, `${tag}${follower}alt="a">`);
  }
}
const ATTRIBUTES = [
  `alt="A"`, `alt='A'`, `alt=A`, `ALT="A"`, `Alt='A'`, `alt = "A"`, `alt\t=\t'A'`, `alt=""`, `alt=''`, `alt=`, `alt`,
  `alt="a b"`, `alt="a'b"`, `alt='a"b'`, `alt="a>b"`, `alt="a<b"`, `alt=a/b`, `alt=a=b`, `alt=a\`b`,
  `src="x.png"`, `src=x`, `title="t" alt="A"`, `alt="A" alt="B"`, `alt="" alt="B"`, `alt='' alt="B"`, `alt= alt="B"`,
  `data-alt="A"`, `xalt="A"`, `alt-x="A"`, `alt/="A"`, `/alt="A"`, `alt="A"/`, `alt="A" /`, `alt=A /`,
  `alt="A"alt="B"`, `a"lt="A"`, `alt="unterminated`, `alt='unterminated`, `"alt=A"`, `alt="A>`, `alt = A`,
  `alt\u00a0=\u00a0"A"`, `alt\u3000="A"`, `alt\u0085="A"`,
];
for (const attribute of ATTRIBUTES) {
  for (const gap of [" ", "\t", "\n", "\u00a0", "\u2003"]) add(`img-attr/${JSON.stringify(attribute)}${JSON.stringify(gap)}`, `<img${gap}${attribute}>`);
  add(`img-attr/${JSON.stringify(attribute)}/self`, `<img ${attribute} />`);
  add(`img-attr/${JSON.stringify(attribute)}/tail`, `<img ${attribute}>tail`);
  add(`img-attr/${JSON.stringify(attribute)}/open`, `<img ${attribute}`);
}

// Entities inside alt: named in each case, unknown, numeric at every edge.
const NAMED = ["amp", "AMP", "Amp", "apos", "gt", "LT", "nbsp", "NBSP", "quot", "QUOT", "copy", "hellip", "amp;amp", "amp ", "ampamp;", "nb\u017fp", "ap\u017fos", "\u017f"];
for (const name of NAMED) add(`entity/named/${name}`, `<img alt="&${name};">`);
const NUMBERS = [
  "#0;", "#00;", "#1;", "#9;", "#10;", "#13;", "#31;", "#32;", "#38;", "#39;", "#60;", "#127;", "#128;", "#159;", "#160;",
  "#255;", "#256;", "#65;", "#065;", "#0000065;", "#x41;", "#X41;", "#x0041;", "#x00000041;", "#xa;", "#xA;", "#xg;",
  "#x;", "#;", "# 1;", "#-1;", "#+1;", "#1.5;", "#x1.5;", "#1e3;", "#0x41;", "#x0x41;", "#65", "#x41", "#&amp;",
  "#xD7FF;", "#xD800;", "#xD83D;", "#xDBFF;", "#xDC00;", "#xDE00;", "#xDFFF;", "#xE000;", "#xFDCF;", "#xFDD0;", "#xFDEF;",
  "#xFDF0;", "#xFEFF;", "#xFFFD;", "#xFFFE;", "#xFFFF;", "#x10000;", "#x1F600;", "#x10FFFD;", "#x10FFFE;", "#x10FFFF;",
  "#x110000;", "#x110001;", "#xFFFFFFFF;", "#x100000000;", "#xFFFFFFFFFFFFFFFFFFFF;", "#55357;", "#56832;", "#55296;",
  "#57343;", "#57344;", "#65534;", "#65535;", "#65536;", "#128512;", "#1114111;", "#1114112;", "#99999999999;",
  "#9999999999999999999999;", "#XD83D;", "#xd83d;", "#Xde00;",
];
for (const number of NUMBERS) add(`entity/numeric/${number}`, `<img alt="&${number}">`);
// Surrogate halves joined and split: JavaScript concatenates the halves into one character.
for (const [high, low] of [["xD83D", "xDE00"], ["55357", "56832"], ["xD83D", "56832"], ["55357", "xDE00"], ["xD800", "xDC00"], ["xDBFF", "xDFFF"]]) {
  add(`surrogate/pair/${high}${low}`, `<img alt="&#${high};&#${low};">`);
  add(`surrogate/reversed/${high}${low}`, `<img alt="&#${low};&#${high};">`);
  add(`surrogate/gap/${high}${low}`, `<img alt="&#${high};x&#${low};">`);
  add(`surrogate/amp-between/${high}${low}`, `<img alt="&#${high};&amp;&#${low};">`);
  add(`surrogate/high-then-literal-low/${high}`, `<img alt="&#${high};\ude00">`);
  add(`surrogate/literal-high-then-low/${low}`, `<img alt="\ud83d&#${low};">`);
  add(`surrogate/triple/${high}${low}`, `<img alt="&#${high};&#${low};&#${high};&#${low};">`);
}
add("surrogate/lone-high", `<img alt="a\ud83db">`);
add("surrogate/lone-low", `<img alt="a\ude00b">`);
add("surrogate/literal-pair", `<img alt="a😀b">`);
add("surrogate/in-tag-name", `<br\ud83d>`);

// Generated: random tags from the pieces above.
const PIECES = [
  ...ATTRIBUTES, "&amp;", "&#x41;", "&#xD83D;", "&#xDE00;", "&#0;", "&#x110000;", "&nbsp;", "&AMP;", "&lt;b&gt;", "&", ";", "#", "x",
  "😀", "\ud83d", "\ude00", ...SPACES.slice(0, 8), "é", "\u212a", "\u017f",
];
const count = flag("--random", 1500);
for (let index = 0; index < count; index++) {
  const parts = Array.from({ length: 1 + Math.floor(random() * 5) }, () => pick(PIECES));
  const tag = pick(["<img ", "<img\t", "<IMG ", "<br ", "<br", "<BR/", "<img", "<i", ""]);
  add(`gen/${index}`, `${tag}${parts.join(pick(["", " ", "\n"]))}${pick([">", "/>", "", " >"])}${pick(["", "x"])}`);
}

for (const [name, html] of cases) {
  const result = droppedTableHtmlText(html);
  console.log(JSON.stringify({ name, markdown: encode(html), text: result === null ? null : encode(result) }));
}
