/**
 * Writes the committed differential corpus for the Go port of
 * visibleTextFromMarkdown (apps/api-go/internal/mdvisible).
 *
 *   node_modules/.bin/tsx apps/api-go/tools/mdvisible-corpus.mts \
 *     > apps/api-go/internal/mdvisible/testdata/corpus.jsonl
 *
 * Each line is {"name":"…","markdown":"<base64 of UTF-16LE units>"}. The
 * Markdown is base64 because a JavaScript string can hold a lone surrogate or a
 * NUL, and JSON text fields cannot round-trip those through Go's decoder.
 *
 * The corpus has three parts, all deterministic:
 *   - `hand` cases: the shapes the TypeScript tests and the product rely on;
 *   - `doc` cases: every Markdown file under docs/ (up to 200k units);
 *   - `gen` cases: seeded random Markdown from a Markdown-ish alphabet, as
 *     token soup and as structured documents.
 *
 *   --random N --seed S   replace the generated part with N fresh cases
 *                         (for a one-off wide differential run; a committed
 *                         corpus keeps the default).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const here = import.meta.dirname;
const repo = join(here, "..", "..", "..");

function option(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  if (index !== -1 && process.argv[index + 1] !== undefined) return process.argv[index + 1]!;
  const prefix = `${name}=`;
  const match = process.argv.find((argument) => argument.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

const RANDOM = Number(option("--random", "0"));
const SEED = Number(option("--seed", "0x9e3779b9"));

function encode(text: string): string {
  const bytes = new Uint8Array(text.length * 2);
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    bytes[index * 2] = unit & 0xff;
    bytes[index * 2 + 1] = unit >> 8;
  }
  return Buffer.from(bytes).toString("base64");
}

const cases: { name: string; markdown: string }[] = [];
const add = (name: string, markdown: string) => cases.push({ name, markdown });

// ---------------------------------------------------------------------------
// hand cases

const hand: [string, string][] = [
  ["empty", ""],
  ["space", " "],
  ["newlines", "\n\n\n"],
  ["bom", "\uFEFFhello"],
  ["nul", "a\u0000b"],
  ["nul-block", "para\n\u0000\nmore"],
  ["crlf", "a\r\nb\r\n\r\nc"],
  ["cr", "a\rb\r\rc"],
  ["tabs", "a\tb\n\n\tcode\tline"],
  ["lone-high", "a\uD800b"],
  ["lone-low", "a\uDC00b"],
  ["lone-pair-order", "\uDC00\uD800"],
  ["astral", "😀 *😀* **😀**"],
  ["bidi", "עברית **العربية**"],
  ["combining", "e\u0301 **é**"],
  ["nbsp", "a\u00A0b"],
  ["zwsp", "a\u200Bb"],
  ["line-separator", "a\u2028b"],
  ["heading", "## Status\n\n1. Review **the diff**\n2. Read [docs](https://example.test/a_(b))"],
  ["fence", "```text\nalpha\n---\nomega\n```"],
  ["fence-noinfo", "```\nx\n```"],
  ["fence-tilde", "~~~~js\nconst a = 1;\n~~~~"],
  ["fence-unclosed", "```\nabc"],
  ["indented-code", "    2. restart()"],
  ["indented-code-blank", "    a\n\n    b"],
  ["quote", "> 1. Review the diff\n> 2. Run the tests"],
  ["nested-quote", "> a\n>> b\n> c"],
  ["table", "| Name | Value |\n| --- | ---: |\n| Alice | 5 |"],
  ["table-align", "a | b | c\n:- | :-: | -:\n1 | 2 | 3"],
  ["table-escape", "| a \\| b | c |\n| --- | --- |\n| `x|y` | z |"],
  ["table-html", "| a | b |\n| --- | --- |\n| <br> | <img alt=\"Chart\"> |"],
  // A footnote's back reference appends a space to the definition's last text; when that text ends
  // in a line ending (a raw HTML tag dropped from the end of the line), the space is the
  // continuation of a segment break and collapses with it.
  ["footnote-trailing-html", "a[^2]\n\n[^2]: y\n    </i>"],
  ["footnote-trailing-html-span", "a[^1][^2]\n\n[^1]: x\n[^2]: y > > <span>\n    block7?\n    </span>"],
  ["footnote-trailing-html-two-lines", "a[^2]\n\n[^2]: first\n    second\n    <b>"],
  ["footnote-trailing-text-newline", "a[^2]\n\n[^2]: y\n    z"],
  // The review's chance hit for the same rule (one in 120 000 random documents), and minimised
  // forms of it: a footnote definition ending in a dropped raw HTML tag, then a reference.
  ["footnote-break-flags-review", "[^1]: | a |\n|-|-|\n| b |\n&amp;**\n<em><p>\n\n[^1]    b"],
  ["footnote-break-flags-min", "[^1]:**\n<m><p>\n\n[^1]"],
  ["footnote-break-flags-min-b", "[^1]:**\n<em><p>\n\n[^1] b"],
  ["footnote-break-flags-min-c", "[^1]:**\n<em><p>\n\n[^1]"],
  ["footnote-break-flags-two-refs", "[^1]:*\n<i>\n\n[^1] [^1]"],
  // A bidi control between a space and the line ending is dropped by hast-util-to-text before it
  // trims, so the space is no longer next to the break and stays unless the inner lines are
  // collapsed against a break: the case that separates the break-after flag of collectText.
  ["bidi-s10-lrm-em", "a \u200e\nb *c*"],
  ["bidi-s10-lrm-strong", "a \u200e\nb **c**"],
  ["bidi-s10-bidi-tab", "a\t\u202a\nb *c*"],
  ["bidi-s10-rlm-link", "a \u200f\nb [c](http://x.y)"],
  ["bidi-s10-alm-code", "a \u061c\nb `c`"],
  ["bidi-s10-two-lines", "a \u200e\nb \u200e\nc *d*"],
  ["bidi-s10-nobidi", "a \nb *c*"],
  ["bidi-s10-last-line", "a \u200e\nb"],
  ["bidi-s10-isolate", "a \u2066\nb *c*"],
  ["bidi-s10-after-br", "a \u200e\nb<br>c"],
  ["footnote-trailing-break", "a[^2]\n\n[^2]: y  \n    </i>"],
  ["table-br-slash-space", "| a<br />b | c |\n|---|---|\n| 1 | 2 |"],
  ["table-br-space", "| a<br >b | c |\n|---|---|\n| 1 | 2 |"],
  ["table-br-tab", "| a<br\t>b | c |\n|---|---|\n| 1 | 2 |"],
  ["table-br-upper", "| a<BR />b | c |\n|---|---|\n| 1 | 2 |"],
  ["table-br-slash", "| a<br/>b | c |\n|---|---|\n| 1 | 2 |"],
  ["table-br-nbsp", "| a<br\u00a0>b | c |\n|---|---|\n| 1 | 2 |"],
  ["table-br-name-continues", "| a<brr>b | c |\n|---|---|\n| 1 | 2 |"],
  ["table-img-surrogate-pair", "| <img alt=\"&#xD83D;&#xDE00;\"> | y |\n|---|---|\n| 1 | 2 |"],
  ["table-img-surrogate-decimal", "| <img alt=\"&#55357;&#56832;!\"> | y |\n|---|---|\n| 1 | 2 |"],
  ["table-img-surrogate-lone", "| <img alt=\"a&#xD83D;b\"> | y |\n|---|---|\n| 1 | 2 |"],
  ["table-img-noncharacter-refs", "| <img alt=\"&#xFFFE;&#xFDD0;&#xFFFF;\"> | y |\n|---|---|\n| 1 | 2 |"],
  ["table-html-long", "| a |\n| --- |\n| <img src=x alt='a &amp; b'> |"],
  ["table-soon", "a | b\n--- | ---\n1 | 2"],
  ["table-inline-only", "| a | b |"],
  ["task-list", "- [ ] todo\n- [x] done\n- [X] upper"],
  ["task-nested", "1. [ ] a\n   - [x] b"],
  ["strikethrough", "~~gone~~ ~single~ ~~~three~~~"],
  ["autolink-literal", "see www.example.test and https://example.test/a_(b) and x@y.test"],
  ["autolink-gfm-protocol", "a ftp://example.test b"],
  ["autolink-angle", "Open <https://example.test/a_(b)> now"],
  ["autolink-email", "<a@b.test>"],
  ["inline-code", "Run `pnpm test` now"],
  ["inline-code-pipes", "``a|b``"],
  ["emphasis", "*a* **b** ***c*** _d_ __e__ ___f___"],
  ["emphasis-nested", "**a *b* c**"],
  ["emphasis-intraword", "a*b*c a_b_c"],
  ["escape", String.raw`C\+\+ is useful \* not emphasis \a`],
  ["entities", "Copyright &copy; and &#x1F600; and &#128512; and &AMP; and &bogus;"],
  ["entity-nosemi", "&copy &amp; &notit;"],
  ["link", "See [docs](https://example.test/a_(b)) next"],
  ["link-title", '[a](https://x.test "t") and [b](<https://y.test/a b>)'],
  ["link-ref", "Read [the guide][g] next\n\n[g]: https://example.test"],
  ["link-collapsed", "[g][] and [g]\n\n[g]: /x"],
  ["link-ref-missing", "[g][missing]"],
  ["link-nested-brackets", "[a [b] c](/x)"],
  ["image", "![alt *text*](/i.png \"title\")"],
  ["image-empty-alt", "![](/i.png)"],
  ["image-ref", "![alt][i]\n\n[i]: /i.png"],
  ["html-block", "<div>\nhi **there**\n</div>\n\nafter"],
  ["html-block-comment", "<!-- c -->\n\npara"],
  ["html-inline", "a <span class=\"x\">b</span> c"],
  ["html-inline-br", "a<br>b"],
  ["html-script", "<script>alert(1)</script>"],
  ["html-type7", "<custom-tag>\nbody\n</custom-tag>\n\nafter"],
  ["setext", "Title\n=====\n\nSub\n---"],
  ["thematic", "a\n\n***\n\n___\n\n- - -"],
  ["list-ordered", "1. a\n2. b\n10. c"],
  ["list-start", "3. a\n4. b"],
  ["list-loose", "- a\n\n- b"],
  ["list-nested", "- a\n  - b\n    - c\n- d"],
  ["list-marker-change", "- a\n+ b\n* c"],
  ["list-code", "- a\n\n      code"],
  ["list-blank-start", "-\n  a"],
  ["list-interrupt", "para\n- item"],
  ["list-interrupt-ordered", "para\n2. item"],
  ["footnote", "a[^1]\n\n[^1]: note **x**"],
  ["footnote-multi", "a[^x] b[^x]\n\n[^x]: n"],
  ["footnote-inline", "text^[inline note]"],
  ["hardbreak", "a  \nb\na\\\nb"],
  ["long-line", "word ".repeat(4_000)],
  ["long-doc", ("# h\n\npara *em* `code`\n\n- a\n- b\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n").repeat(300)],
  ["many-blanks", "a" + "\n".repeat(10_000) + "b"],
  ["deep-quote", ">".repeat(400) + " x"],
  ["deep-quote-100", ">".repeat(100) + " x"],
  // The tree is 253 + 3 deep at 253 quotes (root, the quotes, a paragraph, its text): exactly
  // MaxTreeDepth, answered; one more quote is declined.
  ["deep-quote-253", "> ".repeat(253) + "x"],
  ["deep-quote-254", "> ".repeat(254) + "x"],
  ["deep-quote-255", "> ".repeat(255) + "x"],
  ["deep-list-100", Array.from({ length: 100 }, (_, index) => "  ".repeat(index) + "- x").join("\n")],
  ["deep-list-200", Array.from({ length: 200 }, (_, index) => "  ".repeat(index) + "- x").join("\n")],
  ["deep-ordered-100", Array.from({ length: 100 }, (_, index) => "   ".repeat(index) + "1. x").join("\n")],
  ["deep-mixed-100", Array.from({ length: 100 }, (_, index) => "  ".repeat(index) + (index % 2 ? "> " : "- ") + "x").join("\n")],
  ["bidi-controls", "a\u061Cb\u200Ec\u200Fd\u202Ae\u202Be\u202Cf\u202Dg\u202Eh\u2066i\u2067j\u2068k\u2069l"],
  ["bidi-controls-markup", "**a\u200Eb** `c\u061Cd`\n\n| x\u202Ay |\n|---|\n| z\u2066w |"],
  ["zero-width-space-break", "a\u200b\nb\n\nc\u200bd"],
  ["plain", "hello world"],
  ["plain-punct", "a,b. c? d! e: f; g' h\" i% j$ k@ l/ m- n^ o= p{ q}"],
  ["question", "what is 2 + 2?"],
];

for (const [name, markdown] of hand) add(`hand/${name}`, markdown);

// Every edge of decodeNumericCharacterReference and of the named-reference lookup: the controls
// around 9..13 and 31..32, the DEL..C1 range, surrogates, the noncharacters (U+FDD0..FDEF and
// U+xFFFE/xFFFF of every plane), the astral limit, and case in the names.
const REFERENCES = [
  "#0;", "#x0;", "#1;", "#8;", "#9;", "#10;", "#11;", "#12;", "#13;", "#14;", "#31;", "#32;", "#126;", "#127;", "#128;",
  "#159;", "#160;", "#255;", "#xD7FF;", "#xD800;", "#xDBFF;", "#xDC00;", "#xDFFF;", "#xE000;", "#xFDCF;", "#xFDD0;",
  "#xFDEF;", "#xFDF0;", "#xFFFD;", "#xFFFE;", "#xFFFF;", "#x10000;", "#x1F600;", "#x1FFFE;", "#x1FFFF;", "#x10FFFD;",
  "#x10FFFE;", "#x10FFFF;", "#x110000;", "#1114111;", "#1114112;", "#xFFFFFFFFFF;", "#X41;", "#x0000041;", "#x41;",
  "amp;", "AMP;", "Amp;", "lt;", "LT;", "copy;", "COPY;", "Copy;", "NotEqualTilde;", "bigcup;", "Zopf;", "zopf;", "ThickSpace;",
  "nbsp;", "NBSP;", "amp", "ampx;", "&amp;", "notit;", "notin;",
];
// Every character micromark-extension-gfm-autolink-literal treats as trailing punctuation, once
// and doubled, after each protocol: whether the link ends before it shows only in the token
// stream (the visible text is the same), which is what TestEvents compares.
for (const mark of ["!", '"', "&", "'", ")", "*", ",", ".", ":", ";", "<", "?", "]", "_", "~"]) {
  add(`autolink-trail/${mark}`, `see https://x.test/a${mark} and www.x.test/b${mark}${mark} then`);
  add(`autolink-trail-end/${mark}`, `see https://x.test/a${mark}`);
}
add("autolink-trail/entity", "see https://x.test/a&amp; and https://x.test/b&copy; and https://x.test/c&x");
add("autolink-trail/paren", "see (https://x.test/a) and https://x.test/b) and https://x.test/c(d)");

for (const reference of REFERENCES) add(`charref/${reference}`, `a &${reference} b`);

// ---------------------------------------------------------------------------
// doc cases: every Markdown file under docs/

function walk(directory: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const path = join(directory, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) out.push(...walk(path));
    else if (entry.endsWith(".md") && stat.size < 60_000) out.push(path);
  }
  return out;
}

const docPaths = walk(join(repo, "docs")).sort();
const docStep = Math.max(1, Math.ceil(docPaths.length / 40));
for (let index = 0; index < docPaths.length; index += docStep) {
  const path = docPaths[index]!;
  const text = readFileSync(path, "utf8");
  if (text.length > 4_000) continue;
  add(`doc/${relative(repo, path)}`, text);
}

// ---------------------------------------------------------------------------
// generated cases

let state = SEED;
function random(): number {
  state ^= state << 13;
  state >>>= 0;
  state ^= state >>> 17;
  state ^= state << 5;
  state >>>= 0;
  return state / 0x100000000;
}
const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));

const TOKENS = [
  "*", "**", "***", "_", "__", "~", "~~", "`", "```", "~~~", "#", "##", "######", ">", ">>", "-", "+",
  "1.", "2)", "12.", "|", "---", "===", "[", "]", "(", ")", "![", "](", "<", ">", "/", "\\", "&", "&amp;",
  "&#65;", "&#x1F600;", "&copy", "\n", "\n\n", "\r\n", "\r", "\t", " ", "  ", "\u00A0", "\u2028", "\u0000",
  "\uD800", "\uDC00", "😀", "é", "\u0301", "a", "Z", "9", "word", "x_y", "- [ ] ", "- [x] ", "^[", "]: ",
  "<br>", "<img alt=\"A\">", "<div>", "</div>", "<!--", "-->", "www.x.test", "https://x.test", "ftp://x",
  "x@y.test", "| --- |", ":-:", "[^1]", ": ", "\"q\"", "'q'", "$", "%", "@", "{", "}", "^", "=", "!",
];
const LINES = [
  "# Heading", "## Sub *em*", "para **bold** and `code`", "- item", "1. first", "> quote", "| a | b |",
  "|---|---|", "| 1 | 2 |", "```js", "```", "    indented", "\tcode", "<div>", "</div>", "", "",
  "- [ ] task", "- [x] done", "~~del~~", "a  ", "b\\", "[ref][r]", "[r]: /u", "![i](/i)", "text^[n]",
];

function soup(): string {
  let out = "";
  const count = between(1, 60);
  for (let index = 0; index < count; index++) out += pick(TOKENS);
  return out;
}

function document(): string {
  const blocks = between(1, 12);
  let out = "";
  for (let index = 0; index < blocks; index++) {
    switch (between(0, 8)) {
      case 0:
        out += pick(LINES) + "\n";
        break;
      case 1:
        out += `${"#".repeat(between(1, 6))} ${soup()}\n`;
        break;
      case 2: {
        const rows = between(1, 4);
        out += `| a | b |\n| ${pick(["---", ":--", "--:", ":-:"])} | --- |\n`;
        for (let row = 0; row < rows; row++) out += `| ${soup()} | ${soup()} |\n`;
        break;
      }
      case 3: {
        const depth = between(1, 3);
        const items = between(1, 5);
        for (let item = 0; item < items; item++) {
          out += `${"  ".repeat(depth)}${pick(["-", "*", "+", "1.", "2)"])} ${soup()}\n`;
        }
        break;
      }
      case 4:
        out += `> ${soup()}\n> ${soup()}\n`;
        break;
      case 5:
        out += `\`\`\`${pick(["", "js", "text"])}\n${soup()}\n\`\`\`\n`;
        break;
      case 6:
        out += `${soup()}<span>${soup()}</span>${soup()}\n`;
        break;
      case 7:
        out += `[a]: /u "t"\n\n${soup()}[a]\n`;
        break;
      default:
        out += soup() + "\n";
    }
    out += pick(["\n", "\n", "\n\n", ""]);
  }
  return out;
}

const generated = RANDOM > 0 ? RANDOM : 200;
for (let index = 0; index < generated; index++) {
  add(`gen/${RANDOM > 0 ? "wide" : "soup"}-${index}-${SEED}`, soup());
  add(`gen/${RANDOM > 0 ? "wide" : "doc"}-${index}-${SEED}`, document());
}

// Long random line and a random tail of a real document.
add("gen/long-random", soup().repeat(300));
add("gen/astral-line", "😀a\uD800b\uDC00c".repeat(800));

const lines = cases.map((entry) => JSON.stringify({ name: entry.name, markdown: encode(entry.markdown) }));
process.stdout.write(lines.join("\n") + "\n");
