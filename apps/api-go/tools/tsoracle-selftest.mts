/**
 * Fixture for internal/tsoracle's own test: echoes its arguments as JSON on stdout, writes a line
 * to stderr, and exits 3 (with the first argument as the message) when asked to `fail`.
 */
const [mode, ...rest] = process.argv.slice(2);
process.stderr.write("note on stderr\n");
if (mode === "fail") {
  process.stderr.write(`${rest.join(" ")}\n`);
  process.exit(3);
}
process.stdout.write(`${JSON.stringify([mode, ...rest])}\n`);
