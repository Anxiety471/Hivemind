/**
 * Regenerates internal/filepolicy/testdata/attachment_golden.json: what the TypeScript chat-attachment
 * and drive-name functions answer for a spread of names, MIME types, base64 payloads and slugs. The Go
 * port (internal/filepolicy/attachment.go, policy.go) must give the same answers
 * (attachment_golden_test.go). attachment_golden_test.go regenerates it and requires it byte-identical. Run from the repo root:
 * `node_modules/.bin/tsx apps/api-go/tools/gen-attachment-golden.mts > apps/api-go/internal/filepolicy/testdata/attachment_golden.json`.
 */
import {
  decodeAttachmentBase64, inferAttachmentMimeType, normalizeFileSlug, slugifyFileName, validateDriveName,
} from "../../../packages/core/src/messages/attachments.ts";

const names = ["pic.png","PIC.PNG","pic.JPG","pic.svg","pic.heic","pic.bmp","pic","doc.pdf","doc.md","run.sh","a.ts","a.py","a.yaml","a.csv","a.m4a","a.mp3","a.mp4","a.webm","a.zip","a.tar.gz","a.tgz","a.tar.bz2","a.docx","a.json","README","a.zzz",".gitignore","name.",".","run.exe","RUN.EXE"," run.dll ","run.msi","run.scr","run.com","run.pif","run.exe.txt","run.txt.exe","run.bat","run.js","run.apk","a.TXT","a.Md","x.html","x.css","x.sql","x.toml","x.xml","x.php","x.rs","x.go","x.c","x.cpp","x.java","x.rb","x.swift","x.kt","x.diff","x.patch","x.tsv","x.rtf","x.odt","x.ods","x.xlsx","x.pptx","x.gif","x.webp","x.avif","x.ico","x.mov","x.mkv","x.ogg","x.wav","x.flac","x.aac","x.rar","x.7z","x.gz","x.tar","x.bz2","x.xz","\u212A.TXT","İ.md","a\u0085.txt"," \ufeffa.md\u00a0","a.b.c"];
const mimes = [undefined,"","text/plain","text/markdown","text/csv","text/html","text/x-weird","text/anything","application/octet-stream","application/pdf","application/json","application/javascript","application/vnd.ms-excel","audio/aac","audio/mpeg","audio/x-unlisted","video/mp4","image/png","image/jpeg","image/bmp","image/x-unknown","image/svg+xml","image/heic","application/zip","application/x-msdownload","Application/X-MSDOS-Program; x=1","application/vnd.microsoft.portable-executable","application/x-dosexec","application/x-msi","TEXT/PLAIN","  text/plain  ","text/plain; charset=utf-8",";","   ","not a mime","/plain","text/plain/x","image/\u212A","text/html;profile=mcp-app","application/x-sh","application/yaml","text/x-python","application/x-tar","application/gzip","application/x-gzip","image/jpg","audio/x-wav","audio/wave","video/x-matroska","application/x-zip-compressed","application/x-rar-compressed","text/x-markdown","application/x-yaml","text/yaml","application/x-javascript","text/javascript","text/x-sh","application/x-sql","application/x-toml"];
const infer = [];
for (const name of names) for (const mime of mimes) infer.push({ name, mime: mime ?? null, out: inferAttachmentMimeType(name, mime) });
const MAX = 10 * 1024 * 1024;
const contents = ["", "   ", "aGVsbG8=", " aGVsbG8= ", "aGVs\nbG8=", "aGVsbG8", "aGVs*G8=", "aGVs-G8_", "aG=sbG8=", "aGVsb===", "====", "QR==", "QQ==", "A", "AA", "AAA", "AAAA", "ééé=", "\u3000QQ==\u3000", "\u0085QQ==", "AAAA".repeat(3), "A".repeat(13_981_020), "A".repeat(13_981_016), "A".repeat(13_981_024), "é".repeat(13_981_020)];
const decode = contents.map((content) => {
  try { const bytes = decodeAttachmentBase64(content, MAX); return { content: content.length > 100 ? { repeat: content[0], n: content.length } : content, len: bytes.byteLength, err: null }; }
  catch (e) { return { content: content.length > 100 ? { repeat: content[0], n: content.length } : content, len: null, err: (e as Error).message }; }
});
const small = contents.slice(0, 20).map((content) => {
  try { return { content, max: 3, len: decodeAttachmentBase64(content, 3).byteLength, err: null }; }
  catch (e) { return { content, max: 3, len: null, err: (e as Error).message }; }
});
const slugInputs = ["Report.TXT","a b c.txt","Kelvin \u212A report İ.txt","😀😀.txt","ab-".repeat(60)+".txt",".gitignore","name.","---.txt","","   ","a.b.c","İ","\u212A","Σ.txt","ΑΣ ΑΣ.md","x".repeat(130),"a--b","-a-","  Trim Me  ","a\u0085b","\ud800x","1.2.3","a.","a.b","日本語.txt","ÀÉ.txt","A_B.txt","x.tar.gz"];
const slug = slugInputs.map((input) => {
  let norm: string | null = null, nerr: string | null = null;
  try { norm = normalizeFileSlug(input); } catch (e) { nerr = (e as Error).message; }
  return { input, slugify: slugifyFileName(input), normalize: norm, normalizeErr: nerr };
});
const nameInputs = ["a.txt","  a.txt  ","","   ",".","..","a/b","a\\b","a\u0001b","a\u007fb","x".repeat(255),"x".repeat(256),"😀".repeat(127),"😀".repeat(128),"\u00a0a\u00a0","\ufeffa","\u0085a\u0085","\u3000a","\u2028a\u2029","a\ud800b"];
const driveName = nameInputs.map((input) => {
  try { return { input, out: validateDriveName(input), err: null }; } catch (e) { return { input, out: null, err: (e as Error).message }; }
});
process.stdout.write(JSON.stringify({ infer, decode, small, slug, driveName }));
