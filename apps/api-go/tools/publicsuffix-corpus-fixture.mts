/**
 * Emits the corpus the Go port (`internal/publicsuffix`) must reproduce exactly. TypeScript is the
 * oracle: every `site` is what the real `urlSite` / `hostSite` of
 * packages/core/src/primitives/egress.ts returns (null for undefined).
 *
 * - `url`: inputs to urlSite. Hand-picked classes (suffix kinds, IP literals, trailing dots,
 *   whitespace that JS trim and the URL parser treat differently, userinfo/port/path shapes,
 *   numeric-ish hosts, host punctuation), rule-derived inputs for the public-suffix rules, and a
 *   seeded pseudo-random section (real suffix labels, byte/punctuation mutations of URLs).
 * - `host`: inputs to hostSite, which accepts any string: non-URL shapes, control characters,
 *   brackets, colons, case-mapping edge cases, plus rule-derived and random hosts.
 * - `lower`: every code point whose String.prototype.toLowerCase differs from itself (the trim /
 *   lowercase step of hostSite is JS-specific); Go checks these and that all others are fixed.
 *
 * No input holds a lone surrogate (JSON round-trips them through U+FFFD in Go).
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/publicsuffix-corpus-fixture.mts \
 *     > apps/api-go/internal/publicsuffix/testdata/site-corpus.json
 */
import { hostSite, urlSite } from "../../../packages/core/src/primitives/egress.ts";
import { loadTrie } from "./publicsuffix-trie.mts";

type Entry = [input: string, site: string | null];

const trie = loadTrie();

// Reconstruct each rule (labels joined right-to-left) from the flat trie.
function rules(root: number): { rule: string; flags: number }[] {
  const out: { rule: string; flags: number }[] = [];
  const offsets: number[] = [];
  let offset = 0;
  for (let e = 0; e < trie.edgeLength.length; e += 1) {
    offsets.push(offset);
    offset += trie.edgeLength[e];
  }
  const nodeEdges = (node: number) => {
    const list: number[] = [];
    for (let e = trie.edgeStart[node]; e < trie.edgeStart[node + 1]; e += 1) list.push(e);
    return list;
  };
  const walk = (node: number, labels: string[]) => {
    for (const e of nodeEdges(node)) {
      const label = trie.labelText.slice(offsets[e], offsets[e] + trie.edgeLength[e]);
      const child = trie.edgeChild[e];
      const next = [label, ...labels];
      if (trie.nodeFlags[child] !== 0) out.push({ rule: next.join("."), flags: trie.nodeFlags[child] });
      walk(child, next);
    }
  };
  walk(root, []);
  return out;
}
const suffixRules = rules(trie.rulesRoot);
const exceptionRules = rules(trie.exceptionsRoot);
// Every distinct label of the trie, for the random section.
const labels = [...new Set(suffixRules.concat(exceptionRules).flatMap((r) => r.rule.split(".")))]
  .filter((l) => l !== "*")
  .sort();

let seed = 0x2545f491;
function next(): number {
  // 32-bit LCG (Numerical Recipes constants); the high bits are the better ones.
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed;
}
const rand = (n: number) => Math.floor((next() / 0x100000000) * n);
const pick = <T,>(xs: readonly T[]): T => xs[rand(xs.length)];

const handUrls = [
  // ICANN suffixes, private-section suffixes, exceptions and wildcards.
  "https://example.com", "https://www.example.com/", "http://a.b.example.co.uk/path", "https://co.uk",
  "https://uk", "https://com", "https://example.ck", "https://a.example.ck", "https://www.ck",
  "https://a.www.ck", "https://foo.bar.ck", "https://ck", "https://alice.github.io",
  "https://github.io", "https://a.b.alice.github.io", "https://x.blogspot.com", "https://blogspot.com",
  "https://x.appspot.com", "https://foo.vercel.app", "https://vercel.app", "https://app.s3.amazonaws.com",
  "https://x.s3.us-east-1.amazonaws.com", "https://x.compute.amazonaws.com", "https://deep.sub.example.org",
  "https://example.museum", "https://example.xyz", "https://test.invalid", "https://a.example.unknowntld",
  "https://unknowntld", "https://a.b.c.d.e.f.example.net", "https://city.kawasaki.jp",
  "https://a.city.kawasaki.jp", "https://x.kawasaki.jp", "https://a.b.kawasaki.jp", "https://example.tokyo.jp",
  // IP literals, localhost, single-label.
  "http://127.0.0.1", "http://127.0.0.1:8080/x", "http://10.0.0.1", "http://255.255.255.255",
  "http://0.0.0.0", "http://1.2.3.4.", "http://[::1]", "http://[::1]:3000/", "http://[2001:db8::1]/",
  "http://[2001:DB8::1]/", "http://[::ffff:1.2.3.4]/", "http://[1:2:3:4:5:6:7:8]/", "http://[::]/",
  "http://localhost", "http://localhost:3000", "http://LOCALHOST/", "http://localhost.", "http://intranet",
  "http://a", "http://a.", "http://x.localhost",
  // Trailing dots, leading dots, double dots.
  "http://a.b.", "http://a.b..", "http://example.com.", "http://example.com..", "http://www.example.com.",
  "http://.", "http://..", "http://.example.com", "http://a..b", "http://a..example.com", "http://a.b.c.",
  "http://.com", "http://.co.uk", "http://example.co.uk.", "http://github.io.", "http://alice.github.io.",
  // Uppercase, IDN, punycode.
  "HTTP://EXAMPLE.COM", "HTTPS://Www.Example.CO.UK/Path", "http://münchen.de", "http://MÜNCHEN.DE",
  "http://xn--mnchen-3ya.de", "http://xn--mnchen-3ya.de.", "http://президент.рф", "http://рф",
  "http://xn--p1ai", "http://xn--d1abbgf6aiiy.xn--p1ai", "http://例え.テスト", "http://日本語.jp",
  "http://a.公司.cn", "http://a.xn--55qx5d.cn", "http://ex.ample.xn--fiqs8s", "http://straße.de",
  "http://ſ.de", "http://xn--invalid-.com", "http://xn--.com", "http://faß.de", "http://İstanbul.tr",
  "http://ΑΣ.gr", "http://a.σίγμα.gr", "http://xn--a.com", "http://xn--a-ecp.ru",
  // Userinfo, ports, paths, queries, fragments.
  "http://user@example.com", "http://user:pass@example.com:8080/p?q#f", "http://@example.com",
  "http://:@example.com", "http://a@b@example.com", "http://u:p@[::1]:80/", "https://example.com:443",
  "https://example.com:8443/path?x=1#frag", "http://example.com?x", "http://example.com#x",
  "http://example.com/a/b/c.html", "http://example.com:/", "http://example.com:0", "http://example.com:65535",
  "http://example.com:65536", "http://example.com:99999999", "http://example.com:abc", "http://a.com\\b",
  "http:\\\\example.com", "https:\\\\example.com\\path", "http:/example.com", "http:example.com",
  "https:example.com", "http:///example.com", "http:////example.com", "https://example.com\\@evil.com",
  "https://evil.com\\@example.com", "http://example.com@evil.com", "http://evil.com#@example.com",
  "http://evil.com?@example.com", "http://evil.com:80@example.com",
  // Protocols that are undefined.
  "ftp://example.com", "file:///etc/passwd", "file://host/x", "javascript:alert(1)", "data:text/plain,hi",
  "mailto:a@example.com", "ws://example.com", "wss://example.com", "chrome://settings", "blob:https://example.com/x",
  "about:blank", "//example.com", "example.com", "example.com/path", "", " ", "http://", "https://",
  "http:", "https:", "HtTp://example.com", "hTTps://Example.Com", "http://exa mple.com", "http://exa%20mple.com",
  // JS whitespace (trim) vs URL trim.
  " http://example.com", "http://example.com ", "\u00a0http://example.com", "http://example.com\u00a0",
  "\ufeffhttp://example.com", "http://example.com\ufeff", "\u2028http://example.com\u2029", "\u3000http://example.com\u3000",
  "\u1680http://a.example.com\u202f", "\u205fhttp://example.com\u2000", "\u0085http://example.com", "http://example.com\u0085",
  "\u180ehttp://example.com", "\u200bhttp://example.com", "\thttp://example.com\n", "\r\nhttp://example.com\r\n",
  "\vhttp://example.com\f", "\u0000http://example.com", "http://example.com\u0000", "\u0001http://example.com\u001f",
  // Tab / newline inside.
  "http://exa\tmple.com", "http://exa\nmple.com", "ht\ttp://example.com", "http://example.com\t.uk", "http\n://a.com",
  "http://ex\r\nample.co\n.uk", "http:/\t/example.com",
  // Very long hosts and labels.
  `http://${"a".repeat(63)}.com`, `http://${"a".repeat(64)}.com`, `http://${"a".repeat(255)}.com`,
  `http://${"a".repeat(300)}`, `http://${"a.".repeat(130)}com`, `http://${"ab.".repeat(90)}co.uk`,
  `http://${"é".repeat(70)}.com`, `http://${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(60)}.com`,
  // Numeric-ish hosts.
  "http://1.2.3", "http://1.2.3.4.5", "http://999.1.1.1", "http://0x7f.1", "http://0x7f.0.0.1", "http://0177.0.0.1",
  "http://2130706433", "http://1.2.3.4.example.com", "http://1.example.com", "http://127.1", "http://1e3.com",
  "http://256.256.256.256", "http://1.2.3.256", "http://01.02.03.04", "http://1.2.3.4a", "http://1.2.3.0x4",
  "http://0300.0250.0.1", "http://4294967295", "http://4294967296", "http://0x100000000", "http://12.34.56.78.co.uk",
  "http://123.com", "http://123", "http://123.456", "http://1.1.1.1.1.1", "http://0.0.0.0.0",
  // Punctuation in hosts.
  "http://a_b.example.com", "http://_x.example.com", "http://a-b.example.com", "http://-a.example.com",
  "http://a-.example.com", "http://a!b.com", "http://a$b.com", "http://a&b.com", "http://a'b.com", "http://a(b).com",
  "http://a*b.com", "http://a+b.com", "http://a,b.com", "http://a;b.com", "http://a=b.com", "http://a%41.com",
  "http://%41.com", "http://a%2eb.com", "http://a%zz.com", "http://a b.com", "http://a<b.com", "http://a>b.com",
  "http://a^b.com", "http://a|b.com", "http://a`b.com", "http://a{b}.com", "http://a[b].com", "http://a\\b.com",
  "http://a\u0000b.com", "http://a\u007fb.com", "http://a\u00adb.com", "http://a\u200bb.com", "http://a\u3002b.com",
  "http://a\uff0eb.com", "http://a\uff61b.com", "http://*.example.com", "http://*.com", "http://*.ck", "http://a.*.ck",
  "http://%.com", "http://@.com", "http://:.com", "http://[a].com", "http://[::1", "http://::1", "http://[::1]x",
  "http://[1.2.3.4]", "http://[a:b]", "http://[::g]", "http://[]",
];

const handHosts = [
  "example.com", "www.example.com", "A.B.EXAMPLE.CO.UK", "example.com.", "example.com..", ".", "..", "...", ".com",
  "a..b", "co.uk", "uk", "com", "localhost", "localhost.", "alice.github.io", "a.b.alice.github.io", "github.io",
  "www.ck", "a.www.ck", "x.ck", "a.b.ck", "city.kawasaki.jp", "a.city.kawasaki.jp",
  "127.0.0.1", "127.0.0.1.", "1.2.3.4", "1.2.3", "1.2.3.4.5", "999.999.999.999", "1.1.1.1.example.com", "::1", "[::1]",
  "[::1]:80", "[::1]/x", "[::1", "::1]", "2001:db8::1", "2001:DB8::1", "2a01:e35::1", "fe80::1%eth0", "::ffff:1.2.3.4",
  "[2001:db8::1]", "[2001:DB8::1].", "[x]", "[]", "[", "]", "[a", "a]", "[a]b", "[a].com", "[a]@b.com", "x]@[a", "x]@[a]",
  "host:80", "host:80.", "host:", "host:abc", "host:80:80", "a.b.com:8080", "a.b.com:8080/x", "a.b.com:8080?x", "a.b.com:8080#x",
  "user@a.b.com", "user:pw@a.b.com", "user:pw@a.b.com:80", "a@b@c.com", "@a.com", "@", "@@", ":", "::", ":::", ":80", "a:b:c",
  "http://a.b.com", "https://a.b.com/", "http:a.b.com", "https:/a.b.com", "https:\\\\a.b.com", "HTTP://A.B.COM", "ftp://a.b.com",
  "ws://a.b.com:81/x", "wss://a.b.com", "file://a.b.com/x", "file:///a.b.com", "file:/a.b.com", "file:\\\\a.b.com\\x", "file:a.b.com",
  "data:text/plain,hi.com", "data:", "mailto:a@b.com", "mailto:a.b.com", "foo:bar", "foo://a.b.com", "foo+bar://a.b.com/x",
  "foo.bar://a.b.com", "foo_bar://a.b.com", "1foo://a.b.com", "fo o://a.b.com", "foo:/a.b.com", "foo:///a.b.com", "foo://",
  "//a.b.com", "///a.b.com", "//a.b.com/x", "/a.b.com", "\\\\a.b.com", "a.b.com/x", "a.b.com\\x", "a.b.com?x", "a.b.com#x",
  "a.b.com/x/y.z", "a.b.com?x=a.b.org", "a.b.com#a.b.org", "http://a.b.com\\x.org", "foo://a.b.com\\x.org", "//a.b.com\\x.org",
  " a.b.com ", "\ta.b.com\n", "\u00a0a.b.com\u00a0", "\ufeffa.b.com\ufeff", "\u2028a.b.com\u2029", "\u0085a.b.com\u0085",
  "\u0001a.b.com", "a.b.com\u0001", "\u0001", "\u0001\u0001", " \u0001 ", "a b.com", "a\tb.com", "a\nb.com", "a\rb.com", "a\u0000b.com",
  "a\tb.c\no.m", "http://a\tb.c\no.m", "foo://a\tb.com", "fo\to://a.b.com", "a:\t80", "a:8\t0", "a\t:80", "a\u000b.com",
  "a.b.com\\", "a.b.com/", "a.b.com//", "a.b.com?", "a.b.com#", "a.b.com:", "a.b.com.:80", "a.b.com..:80",
  "münchen.de", "MÜNCHEN.DE", "xn--mnchen-3ya.de", "президент.рф", "рф", "公司.cn", "a.公司.cn", "日本語.jp", "faß.de", "ΑΣ", "ΑΣ.gr", "ΑΣΑ", "Σ", "ΑΣ.", "ΑΣ.Σ",
  "A'Σ", "ΑΣ'", "ΑΣ\u0301", "Α\u0301Σ", "ΑΣΑΣ", "Α.Σ", "Σ.Α", "ΑΣ\u2019", "ΑΣ\u2019Α", "Α\u00b7Σ", "ΑΣ\u00b7Α", "1Σ", "Σ1", "ΑΣ1", "a-Σ", "ΑΣ-", "Αὐ\u0345Σ", "ǅΣ",
  "İ.com", "İSTANBUL.TR", "I\u0307.com", "ẞ.de", "K.com", "\u212a.com", "\u212b.com", "Å.no", "\u03a3\u03a3", "ǅ.com", "ᾈ.gr", "Ⅷ.com", "ⓐ.com", "Ａ.com",
  "\ud83d\ude00.com", "a.\ud83d\ude00", "\ud83d\ude00", "𐐀.com", "𐐀𐐁.𐐂", "a𐐀Σ", "𝐀.com",
  "-a.com", "a-.com", "a_b.com", "_a.com", "a!.com", "!.com", "a b", " ", "", "\u00a0", "\ufeff", "\u2028", "\u0085", "\u180e",
  "a%41.com", "%41.com", "a.com%", "a.%", "a.b.%2e", "*.com", "*", "a.*", "*.ck", "*.*.ck", "x.*.ck",
  "a".repeat(63) + ".com", "a".repeat(64) + ".com", "a".repeat(255) + ".com", "a".repeat(256) + ".com", "a".repeat(300),
  "a.".repeat(130) + "com", "é".repeat(70) + ".com", `${"a".repeat(64)}.a.com`, `a.${"a".repeat(64)}.com`, `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}`,
  "a.com.", "a.com.", "a.com. ", " a.com.", ". ", " .", "a. ", "a.\u00a0", "a.\ufeff", ".\u00a0",
  "data:a.b.com", "data:/a.b.com", "DATA:a.b.com", "Data://a.b.com", " data:a.b.com", "x data:a.b.com",
];

function entries<T>(inputs: readonly string[], f: (s: string) => T): [string, T][] {
  return inputs.map((s) => [s, f(s)]);
}
const norm = (v: string | undefined): string | null => v ?? null;
const url = (s: string): Entry => [s, norm(urlSite(s))];
const host = (s: string): Entry => [s, norm(hostSite(s))];
void entries;

const urls: Entry[] = handUrls.map(url);
const hosts: Entry[] = handHosts.map(host);

// Every public-suffix rule gets a registrable name under it, the bare rule on every fourth rule and
// a URL on every fifth (the fixture stays small); wildcard rules get a concrete label, exception
// rules (`!www.ck`) are the name the exception keeps registrable, and all of them are included.
suffixRules.forEach(({ rule }, i) => {
  const concrete = rule.replaceAll("*", "wild");
  hosts.push(host(`sub.${concrete}`));
  if (i % 4 === 0) hosts.push(host(concrete));
  if (i % 5 === 0) urls.push(url(`https://deep.sub.${concrete}/`));
});
for (const { rule } of exceptionRules) {
  hosts.push(host(rule), host(`sub.${rule}`));
  urls.push(url(`https://sub.${rule}/`));
}

// Seeded random section.
const alpha = "abcdefghijklmnopqrstuvwxyz0123456789-_";
const punct = ["!", '"', "#", "$", "%", "&", "'", "(", ")", "*", "+", ",", "-", ".", "/", ":", ";", "<", "=", ">", "?", "@", "[", "\\", "]", "^", "_", "`", "{", "|", "}", "~", " ", "\t", "\n", "\r", "\u0000", "\u0001", "\u001f", "\u007f", "\u0085", "\u00a0", "\u00ad", "\u200b", "\u2028", "\u3002", "\ufeff", "é", "Ä", "Σ", "ς", "İ", "ß", "日", "\ud83d\ude00", "%41", "%2e", "..", "::", "[::1]", "0x7f", "1.2.3.4"];
function randomLabel(): string {
  const n = 1 + rand(8);
  let s = "";
  for (let i = 0; i < n; i += 1) s += alpha[rand(alpha.length)];
  return s;
}
function randomHost(): string {
  const parts: string[] = [];
  for (let i = rand(3); i > 0; i -= 1) parts.push(rand(4) === 0 ? pick(labels) : randomLabel());
  // A real suffix, from the rules, usually; sometimes a random run of real labels.
  if (rand(5) === 0) {
    for (let i = 1 + rand(3); i > 0; i -= 1) parts.push(pick(labels));
  } else {
    parts.push(pick(suffixRules).rule.replaceAll("*", randomLabel()));
  }
  return parts.join(".");
}
function mutate(s: string): string {
  const chars = [...s];
  for (let n = rand(4); n > 0; n -= 1) {
    const at = rand(chars.length + 1);
    const op = rand(3);
    if (op === 0) chars.splice(at, 0, pick(punct));
    else if (op === 1 && chars.length > 0) chars.splice(at % chars.length, 1);
    else if (chars.length > 0) chars[at % chars.length] = pick(punct);
  }
  return chars.join("");
}
const schemes = ["http://", "https://", "HTTP://", "http:", "https:\\\\", "//", "", "ftp://", "http:/", "https:///", " http://", "http://user@", "http://u:p@", "https://@"];
const tails = ["", "/", "/a/b", "?q=1", "#f", ":80", ":8080/x", ":", ":x", "\\x", "/%2e", "?@a.com", "#@a.com", ".", "..", "\t", " "];
for (let i = 0; i < 3200; i += 1) {
  let input = `${pick(schemes)}${randomHost()}${pick(tails)}`;
  if (rand(3) !== 0) input = mutate(input);
  urls.push(url(input));
}
for (let i = 0; i < 1600; i += 1) {
  let input = rand(2) === 0 ? randomHost() : `${pick(["", "[", "http://", "//", "a@", "a:b@", "x:", "::", "data:", "foo:", "foo://", "file://", " ", "\u00a0"])}${randomHost()}${pick(tails)}`;
  if (rand(2) === 0) input = mutate(input);
  hosts.push(host(input));
}

const lower: [number, string][] = [];
for (let cp = 0; cp <= 0x10ffff; cp += 1) {
  if (cp >= 0xd800 && cp <= 0xdfff) continue;
  const s = String.fromCodePoint(cp);
  const l = s.toLowerCase();
  if (l !== s) lower.push([cp, l]);
}

process.stdout.write(
  `${JSON.stringify({ tldts: trie.tldts, url: urls, host: hosts, lower })}\n`,
);
