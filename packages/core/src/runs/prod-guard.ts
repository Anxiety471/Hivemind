/**
 * Prod guard: shell commands that change a live service or a live file. The check reads the command
 * text only, so it catches the commands a bot writes plainly and not an encoded or otherwise hidden
 * payload. Each class has a stable name; it is recorded as `prod-guard:<class>` on the effect.
 */

/** Directories a write must not land in. The live checkout is added by the caller at runtime. */
export const DEFAULT_PROTECTED_ROOTS: readonly string[] = ["/etc", "/opt", "/var/www"];
const PROTECTED_NAME_PREFIXES = ["/var/lib/rakazo-"];

export interface ShellGuardOptions {
  /** Absolute directories a write must not land in; defaults to DEFAULT_PROTECTED_ROOTS. */
  readonly protectedRoots?: readonly string[];
  /**
   * Absolute directories inside a protected root that hold data, not code. A target equal to or
   * under one of them is not protected, even when it is also under a protected root.
   */
  readonly ignoredRoots?: readonly string[];
  /** Absolute directory the command starts in, when the caller knows it. Relative writes resolve here. */
  readonly cwd?: string;
}

const SYSTEMCTL_CHANGES = new Set([
  "restart",
  "try-restart",
  "reload-or-restart",
  "reload-or-try-restart",
  "try-reload-or-restart",
  "force-reload",
  "start",
  "stop",
  "reload",
  "kill",
  "enable",
  "reenable",
  "disable",
  "mask",
  "unmask",
  "isolate",
  "reboot",
  "poweroff",
  "halt",
  "set-property",
]);
const SYSTEMCTL_VALUE_FLAGS = new Set([
  "-H",
  "-M",
  "-t",
  "-p",
  "-o",
  "-s",
  "--host",
  "--machine",
  "--type",
  "--property",
  "--output",
  "--signal",
]);
const SERVICE_CHANGES = new Set([
  "restart",
  "start",
  "stop",
  "reload",
  "force-reload",
  "try-restart",
]);
const NGINX_SIGNALS = new Set(["reload", "stop", "quit"]);
const DOCKER_CHANGES = new Set(["restart", "stop", "rm", "start", "kill"]);
const COMPOSE_CHANGES = new Set(["up", "down", "restart", "stop", "kill", "rm"]);
/** Global options that take a value, for the docker CLI and docker compose. */
const DOCKER_VALUE_FLAGS = new Set([
  "-H",
  "--host",
  "-c",
  "--context",
  "-l",
  "--log-level",
  "--config",
  "--tlscacert",
  "--tlscert",
  "--tlskey",
  "-f",
  "--file",
  "-p",
  "--project-name",
  "--project-directory",
  "--env-file",
  "--profile",
  "--ansi",
  "--progress",
  "--parallel",
]);
/** exec's own options that take a value and come before the container. */
const DOCKER_EXEC_VALUE_FLAGS = new Set([
  "-e",
  "--env",
  "-u",
  "--user",
  "-w",
  "--workdir",
  "--detach-keys",
  "--index",
]);
const PACKAGE_MANAGERS = new Set(["apt", "apt-get", "snap"]);
const PACKAGE_CHANGES = new Set(["install", "remove", "purge"]);
const DPKG_CHANGE_FLAGS = new Set(["-i", "-r", "-P", "--install", "--remove", "--purge"]);
const SSH_VALUE_FLAGS = new Set([
  "-b",
  "-c",
  "-D",
  "-E",
  "-e",
  "-F",
  "-I",
  "-i",
  "-J",
  "-L",
  "-l",
  "-m",
  "-O",
  "-o",
  "-p",
  "-Q",
  "-R",
  "-S",
  "-W",
  "-w",
]);
const TRUNCATE_VALUE_FLAGS = new Set(["-s", "--size", "-r", "--reference"]);
/** chmod options that take no mode and no path; any other leading "-" word is a symbolic mode. */
const CHMOD_OPTIONS = /^(--[a-z-]+(=.*)?|-[RfvcHLP]+)$/;
const CHMOD_MODE = /^([ugoa]*[-+=]|[0-7]+$)/;
/** Commands that run another command after their own options, with the options that take a value. */
const WRAPPER_VALUE_FLAGS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["sudo", new Set(["-u", "-g", "-C", "-p", "-r", "-t", "-U"])],
  ["env", new Set(["-u", "-C", "-S"])],
  ["nice", new Set(["-n"])],
  ["timeout", new Set(["-s", "-k"])],
  ["nohup", new Set()],
  ["exec", new Set()],
  ["time", new Set()],
]);
/** Shells that execute their input, whether a script file, `-c` text, or stdin. */
const SHELL_NAMES = new Set(["bash", "sh", "zsh", "dash"]);
/** Interpreters whose script file is classified when this run wrote it. */
const SCRIPT_RUNNERS = new Set([...SHELL_NAMES, "python", "python3"]);
const MAX_NESTING = 4;

export const PROD_GUARD_CLASSES = [
  "systemctl",
  "service",
  "nginx-signal",
  "docker",
  "package-manager",
  "protected-write",
] as const;
export type ProdGuardClass = (typeof PROD_GUARD_CLASSES)[number];

/** Triggers where a person is there to answer a card. Every other trigger has nobody to ask. */
const PERSON_ANSWERABLE_TRIGGERS = new Set([
  "user",
  "bot_message",
  "call_end",
  "follow_up",
  "messaging",
]);

export function runTriggerCanAsk(trigger: string): boolean {
  return PERSON_ANSWERABLE_TRIGGERS.has(trigger);
}

/** The `reviewReason` stored on the effect and shown on its card. */
export function prodGuardReason(guardClass: string): string {
  return `prod-guard:${guardClass}`;
}

/**
 * The text a shell call runs. The shell handler runs exactly this, so the guard classifies the same
 * text and the two cannot drift; a non-string value is stringified the same way the handler does.
 */
export function shellCommandText(args: Record<string, unknown>): string {
  return String(args.command ?? args.cmd ?? "");
}

export interface ShellInspection {
  /** The first protected class the command (or a payload it runs) matches. */
  guard?: string;
  /** Script paths the command runs, for the caller to match against files the run wrote. */
  scripts: string[];
}

interface Scan {
  readonly out: ShellInspection;
  readonly roots: readonly string[];
  readonly ignored: readonly string[];
}

/** Classifies a shell command text, including ssh and `sh -c` payloads and command chains. */
export function inspectShellCommand(
  command: string,
  options: ShellGuardOptions = {},
): ShellInspection {
  const scan: Scan = {
    out: { scripts: [] },
    roots: (options.protectedRoots ?? DEFAULT_PROTECTED_ROOTS).map(normalizePath),
    ignored: (options.ignoredRoots ?? []).map(normalizePath),
  };
  const start = options.cwd === undefined ? undefined : normalizePath(options.cwd);
  inspectText(command, 0, scan, start);
  return scan.out;
}

/** The protected class of a shell command text, or undefined when none matches. */
export function prodGuardClass(command: string, options?: ShellGuardOptions): string | undefined {
  return inspectShellCommand(command, options).guard;
}

/** Whether a script path a command runs names a file a run wrote at `writtenPath`. */
export function shellScriptMatches(script: string, writtenPath: string): boolean {
  const run = script.replace(/^\.\//, "");
  const written = writtenPath.replace(/^\.\//, "");
  return run === written || run.endsWith(`/${written}`) || written.endsWith(`/${run}`);
}

/**
 * Classifies one command text. `startDir` is the directory it starts in when known; a `cd`, `pushd`
 * or `popd` moves it, and a command it cannot follow leaves it unknown.
 */
function inspectText(text: string, depth: number, scan: Scan, startDir: string | undefined): void {
  if (depth > MAX_NESTING) return;
  // The directory this command text is in, while it is known.
  let cwd = startDir;
  for (const segment of shellSegments(text)) {
    // A substitution or stdin body runs where the command is, so it starts in the same directory.
    for (const embedded of segment.embedded) inspectText(embedded, depth + 1, scan, cwd);
    const words = unwrapCommand(segment.words);
    const [head = "", ...args] = words;
    const name = commandName(head);
    // eval joins its words and runs the result as shell text, so the text is classified.
    if (name === "eval" && args.length > 0) inspectText(args.join(" "), depth + 1, scan, cwd);
    for (const target of [...segment.redirects, ...writeTargets(name, args)]) {
      const resolved = resolveFrom(cwd, target);
      if (resolved !== undefined && isProtectedPath(resolved, scan))
        flag(scan.out, "protected-write");
    }
    if (name === "cd" || name === "pushd") {
      cwd = changeDirectory(cwd, positionals(args)[0]);
      continue;
    }
    if (name === "popd") {
      cwd = undefined;
      continue;
    }
    if (
      name === "systemctl" &&
      SYSTEMCTL_CHANGES.has(positionals(args, SYSTEMCTL_VALUE_FLAGS)[0] ?? "")
    ) {
      flag(scan.out, "systemctl");
    }
    if (name === "service" && SERVICE_CHANGES.has(positionals(args)[1] ?? ""))
      flag(scan.out, "service");
    if (head.startsWith("/etc/init.d/") && SERVICE_CHANGES.has(args[0] ?? ""))
      flag(scan.out, "service");
    if (name === "nginx" && args.some(isNginxSignal)) flag(scan.out, "nginx-signal");
    if (name === "docker" || name === "docker-compose") inspectDocker(name, args, depth, scan);
    if (PACKAGE_MANAGERS.has(name) && PACKAGE_CHANGES.has(positionals(args)[0] ?? "")) {
      flag(scan.out, "package-manager");
    }
    if (name === "dpkg" && args.some((arg) => DPKG_CHANGE_FLAGS.has(arg))) {
      flag(scan.out, "package-manager");
    }
    if (name === "ssh") {
      const payload = afterHost(args);
      if (payload.length > 0) inspectText(payload.join(" "), depth + 1, scan, undefined);
    }
    if (SCRIPT_RUNNERS.has(name) || name === "source" || name === ".") {
      inspectRunner(args, depth, scan, cwd);
    } else if (head.startsWith("/") || head.startsWith("./") || head.startsWith("../")) {
      scan.out.scripts.push(head);
    }
  }
}

function isNginxSignal(arg: string, index: number, args: string[]): boolean {
  if (arg === "-s") return NGINX_SIGNALS.has(args[index + 1] ?? "");
  return /^-s/.test(arg) && NGINX_SIGNALS.has(arg.slice(2));
}

function inspectDocker(name: string, args: string[], depth: number, scan: Scan): void {
  const operands = positionals(args, DOCKER_VALUE_FLAGS);
  const [first = "", second = ""] = name === "docker" ? operands : ["compose", operands[0] ?? ""];
  if (DOCKER_CHANGES.has(first)) flag(scan.out, "docker");
  if (first === "container" && DOCKER_CHANGES.has(second)) flag(scan.out, "docker");
  if (first === "compose" && COMPOSE_CHANGES.has(second)) flag(scan.out, "docker");
  const payload = dockerExecCommand(name, args);
  if (payload.length > 0) inspectText(shellText(payload), depth + 1, scan, undefined);
}

/**
 * The command an exec runs in its container: the words after exec, its options and the container or
 * compose service. Empty for every other docker command. The command after the container is taken
 * verbatim, so a shell's own -c is not read as the docker global -c.
 */
function dockerExecCommand(name: string, args: string[]): string[] {
  const words = afterOptions(args, DOCKER_VALUE_FLAGS);
  const sub = name === "docker" && (words[0] === "container" || words[0] === "compose") ? 1 : 0;
  const verb = afterOptions(words.slice(sub), DOCKER_VALUE_FLAGS);
  if (verb[0] !== "exec") return [];
  return afterOptions(verb.slice(1), DOCKER_EXEC_VALUE_FLAGS).slice(1);
}

/** The words from the first non-option on, skipping the value of each option in `valueFlags`. */
function afterOptions(args: string[], valueFlags: ReadonlySet<string>): string[] {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--") return args.slice(index + 1);
    if (!arg.startsWith("-")) return args.slice(index);
    if (valueFlags.has(arg)) index += 1;
  }
  return [];
}

/** Shell text for words a tokenizer split, re-quoting each so a -c payload stays one word. */
function shellText(words: string[]): string {
  const quoted = words.map((word) =>
    /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : quoteWord(word),
  );
  return quoted.join(" ");
}

function quoteWord(word: string): string {
  return `'${word.replace(/'/g, "'\\''")}'`;
}

/** A shell or interpreter runs its `-c` payload, or the script file it is given. */
function inspectRunner(args: string[], depth: number, scan: Scan, cwd: string | undefined): void {
  const commandFlag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
  const payload = args[commandFlag + 1];
  if (commandFlag >= 0 && payload !== undefined) {
    inspectText(payload, depth + 1, scan, cwd);
    return;
  }
  const script = positionals(args)[0];
  if (script !== undefined && script !== "-") scan.out.scripts.push(script);
}

function flag(out: ShellInspection, guardClass: ProdGuardClass): void {
  out.guard ??= guardClass;
}

/** Words after the first positional argument, which an ssh command takes as its host. */
function afterHost(args: string[]): string[] {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (!arg.startsWith("-")) return args.slice(index + 1);
    if (SSH_VALUE_FLAGS.has(arg)) index += 1;
  }
  return [];
}

/** Whether ssh's flags say it runs no remote command, which leaves its stdin unused. */
function sshRunsNoCommand(args: string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (!arg.startsWith("-")) return false;
    if (SSH_VALUE_FLAGS.has(arg)) index += 1;
    else if (/^-[A-Za-z]+$/.test(arg) && arg.includes("N")) return true;
  }
  return false;
}

/** Arguments that are not options, skipping the value of each option in `valueFlags`. */
function positionals(args: string[], valueFlags: ReadonlySet<string> = new Set()): string[] {
  const found: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--") return [...found, ...args.slice(index + 1)];
    if (!arg.startsWith("-")) found.push(arg);
    else if (valueFlags.has(arg)) index += 1;
  }
  return found;
}

/** Strips the variable assignments and wrapper commands (sudo, env, timeout...) before a command. */
function unwrapCommand(words: string[]): string[] {
  let rest = words;
  for (;;) {
    rest = rest.slice(assignmentCount(rest));
    const head = rest[0];
    if (head !== undefined && commandName(head) === "command") {
      // The command builtin runs the words after its own options; -v/-V only print a path.
      const ran = commandOperand(rest.slice(1));
      if (ran === undefined) return rest;
      rest = ran;
      continue;
    }
    const wrapper = head === undefined ? undefined : WRAPPER_VALUE_FLAGS.get(commandName(head));
    if (head === undefined || wrapper === undefined) return rest;
    let index = 1;
    while (index < rest.length && (rest[index] ?? "").startsWith("-")) {
      const takesValue = wrapper.has(rest[index] ?? "");
      const isEnd = rest[index] === "--";
      index += takesValue ? 2 : 1;
      if (isEnd) break;
    }
    // timeout takes its duration before the command.
    if (commandName(head) === "timeout") index += 1;
    rest = rest.slice(index);
  }
}

/**
 * The words the command builtin runs: its own options are stripped and the rest is the command.
 * -v and -V only print where a name resolves, so undefined means no command runs at all.
 */
function commandOperand(args: string[]): string[] | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--") return args.slice(index + 1);
    if (/^-[a-zA-Z]*[vV]/.test(arg)) return undefined;
    if (!arg.startsWith("-")) return args.slice(index);
  }
  return [];
}

function assignmentCount(words: string[]): number {
  let count = 0;
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[count] ?? "")) count += 1;
  return count;
}

function commandName(word: string): string {
  return word.slice(word.lastIndexOf("/") + 1);
}

/** The directory a cp, mv, install or ln writes into, given as -t, -tDIR or --target-directory. */
function targetDirectoryOf(args: string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "-t" || arg === "--target-directory") return args[index + 1];
    if (arg.startsWith("--target-directory=")) return arg.slice("--target-directory=".length);
    if (/^-t./.test(arg)) return arg.slice(2);
  }
  return undefined;
}

/**
 * Destinations a command writes. Every path operand counts for rm, tee and truncate; the mode of
 * chmod and the owner of chown are not paths; the last operand counts for cp, mv, install, ln and
 * rsync unless a target directory names it; the `of=` value counts for dd.
 */
function writeTargets(name: string, args: string[]): string[] {
  const operands = positionals(args);
  switch (name) {
    case "tee":
    case "rm":
      return operands;
    case "truncate":
      return positionals(args, TRUNCATE_VALUE_FLAGS);
    case "chmod":
      return chmodTargets(args);
    case "chown":
      return operands.slice(1);
    case "cp":
    case "mv":
    case "install":
    case "ln": {
      const directory = targetDirectoryOf(args);
      if (directory !== undefined) return [directory];
      return operands.slice(-1);
    }
    case "rsync":
      return operands.slice(-1);
    case "dd":
      return args.filter((arg) => arg.startsWith("of=")).map((arg) => arg.slice(3));
    case "sed":
      return args.some(isInPlaceFlag) ? operands : [];
    default:
      return [];
  }
}

/**
 * chmod's operands are a mode and then the files. A mode can itself start with "-" (chmod -x f), so
 * only known option words are dropped before the mode is taken off the front.
 */
function chmodTargets(args: string[]): string[] {
  const operands = args.filter((arg) => !CHMOD_OPTIONS.test(arg));
  if (args.some((arg) => arg.startsWith("--reference"))) return operands;
  const [mode, ...files] = operands;
  return mode !== undefined && CHMOD_MODE.test(mode) ? files : operands;
}

function isInPlaceFlag(arg: string): boolean {
  return arg.startsWith("--in-place") || /^-[^-]*i/.test(arg);
}

/**
 * A path as the shell will see it, given the directory a `cd` in the same command moved to. Paths
 * that start with `~` or `$` depend on the environment, so they are not resolved.
 */
function resolveFrom(cwd: string | undefined, target: string): string | undefined {
  if (target.startsWith("/")) return target;
  if (target === "" || /^[~$]/.test(target) || cwd === undefined) return undefined;
  return `${cwd}/${target}`;
}

function changeDirectory(cwd: string | undefined, target: string | undefined): string | undefined {
  const next = target === undefined ? undefined : resolveFrom(cwd, target);
  return next === undefined ? undefined : normalizePath(next);
}

/** Equal to `root` or under it, on whole path segments: /srv/app-old is not under /srv/app. */
function isUnderRoot(resolved: string, root: string): boolean {
  return resolved === root || resolved.startsWith(root.endsWith("/") ? root : `${root}/`);
}

function isProtectedPath(path: string, scan: Scan): boolean {
  const resolved = normalizePath(path);
  if (scan.ignored.some((root) => isUnderRoot(resolved, root))) return false;
  return (
    scan.roots.some((root) => isUnderRoot(resolved, root)) ||
    PROTECTED_NAME_PREFIXES.some((prefix) => resolved.startsWith(prefix))
  );
}

/**
 * The data roots to ignore: only those strictly inside a protected root. A data root that is a
 * protected root itself, or above one, would unguard the code beside it (DATA_DIR set to /, /etc or
 * a relative path), so it is dropped.
 */
export function dataRootsToIgnore(
  protectedRoots: readonly string[],
  dataRoots: readonly string[],
): string[] {
  const roots = protectedRoots.map(normalizePath);
  const kept: string[] = [];
  for (const data of dataRoots) {
    if (!data.startsWith("/")) continue;
    const resolved = normalizePath(data);
    if (roots.some((root) => resolved !== root && isUnderRoot(resolved, root))) kept.push(resolved);
  }
  return kept;
}

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/**
 * Length of a line continuation (a backslash then a newline, or a backslash then CRLF) at `index`,
 * or 0. The shell reads it as nothing at all, so it joins the two lines.
 */
function lineContinuation(text: string, index: number): number {
  if (text.charAt(index) !== "\\") return 0;
  if (text.startsWith("\r\n", index + 1)) return 3;
  return text.charAt(index + 1) === "\n" ? 2 : 0;
}

interface ShellSegment {
  words: string[];
  /** Targets of `>`, `>|` and `>>` redirections in the segment. */
  redirects: string[];
  /** Shell text the segment runs from inside it: `$( )` and backticks in double quotes, stdin bodies. */
  embedded: string[];
  /** The segment's stdout is the next segment's stdin (a single pipe, not ||). */
  piped: boolean;
}

interface PendingHeredoc {
  readonly delimiter: string;
  readonly stripTabs: boolean;
  /** The segment the heredoc operator is in. */
  readonly target: ShellSegment;
}

/** Splits shell text into simple commands on operators, honouring quotes, escapes and comments. */
function shellSegments(text: string): ShellSegment[] {
  const segments: ShellSegment[] = [];
  let segment: ShellSegment = { words: [], redirects: [], embedded: [], piped: false };
  let word: string | undefined;
  let quote: string | undefined;
  let redirectNext = false;
  let heredocs: PendingHeredoc[] = [];

  const endWord = () => {
    if (word === undefined) return;
    (redirectNext ? segment.redirects : segment.words).push(word);
    redirectNext = false;
    word = undefined;
  };
  const endSegment = (piped = false) => {
    endWord();
    redirectNext = false;
    segment.piped = piped;
    if (segment.words.length > 0 || segment.redirects.length > 0 || segment.embedded.length > 0) {
      segments.push(segment);
    }
    segment = { words: [], redirects: [], embedded: [], piped: false };
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    const joined = quote === "'" ? 0 : lineContinuation(text, index);
    if (joined > 0) {
      index += joined - 1;
      continue;
    }
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else if (char === "\\" && quote === '"' && index + 1 < text.length) {
        index += 1;
        word = `${word ?? ""}${text.charAt(index)}`;
      } else if (quote === '"' && char === "$" && text.startsWith("$((", index)) {
        const arithmetic = readArithmetic(text, index + 1);
        segment.embedded.push(...arithmetic.embedded);
        word = (word ?? "") + text.slice(index, arithmetic.end);
        index = arithmetic.end - 1;
      } else if (quote === '"' && char === "$" && text.charAt(index + 1) === "(") {
        // A command substitution inside double quotes runs its text, so it is classified.
        const close = closingParen(text, index + 1);
        segment.embedded.push(text.slice(index + 2, close));
        index = close;
      } else if (quote === '"' && char === "`") {
        const close = text.indexOf("`", index + 1);
        const end = close === -1 ? text.length : close;
        segment.embedded.push(text.slice(index + 1, end));
        index = end;
      } else word = `${word ?? ""}${char}`;
      continue;
    }
    if (char === "\n" && heredocs.length > 0) {
      // The bodies of the heredocs on the line start after it; they are skipped or classified.
      endSegment();
      index = readHeredocBodies(text, index, heredocs, segments);
      heredocs = [];
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      word = word ?? "";
    } else if (char === "\\") {
      if (index + 1 < text.length) {
        index += 1;
        word = `${word ?? ""}${text.charAt(index)}`;
      }
    } else if (char === "#" && word === undefined) {
      // A comment starts at a word boundary and runs to the end of the line; the newline still ends
      // the segment.
      const end = text.indexOf("\n", index);
      index = end === -1 ? text.length : end - 1;
    } else if (char === " " || char === "\t" || char === "\r") {
      endWord();
    } else if (char === "<" && text.startsWith("<<<", index)) {
      // A here-string is one word of input; a shell given it runs that text.
      endWord();
      const at = skipBlanks(text, index + 3);
      const input = readHeredocWord(text, at);
      if (shellRunsStdin(segment.words)) segment.embedded.push(input.word);
      index = input.end - 1;
    } else if (char === "<" && text.startsWith("<<", index)) {
      // A heredoc: its delimiter word follows; the body starts on the next line.
      endWord();
      let at = index + 2;
      const stripTabs = text.charAt(at) === "-";
      if (stripTabs) at += 1;
      const delimiter = readHeredocWord(text, skipBlanks(text, at));
      heredocs.push({
        delimiter: delimiter.word,
        stripTabs,
        target: segment,
      });
      index = delimiter.end - 1;
    } else if (char === ">" || char === "<") {
      // A file-descriptor number before a redirect (2>) is not a word.
      if (word !== undefined && /^\d+$/.test(word)) word = undefined;
      endWord();
      // `>|` clobbers the file, so it is a redirect as well.
      if (text.charAt(index + 1) === ">" || text.charAt(index + 1) === "|") index += 1;
      // A descriptor duplication (2>&1) names no file.
      const duplicates = text.slice(index + 1).match(/^&-?\d*/);
      if (duplicates) {
        index += duplicates[0].length;
        redirectNext = false;
      } else redirectNext = char === ">";
    } else if (char === "$" && text.startsWith("$((", index)) {
      // Arithmetic runs no command of its own; a shift inside it is not a heredoc.
      const arithmetic = readArithmetic(text, index + 1);
      segment.embedded.push(...arithmetic.embedded);
      word = (word ?? "") + text.slice(index, arithmetic.end);
      index = arithmetic.end - 1;
    } else if (char === "(" && word === undefined && text.startsWith("((", index)) {
      // An arithmetic command is the same text: nothing in it runs but a substitution.
      const arithmetic = readArithmetic(text, index);
      segment.embedded.push(...arithmetic.embedded);
      index = arithmetic.end - 1;
    } else if (";&|()`\n".includes(char)) {
      // A single pipe carries this segment stdout into the next segment.
      endSegment(char === "|" && text.charAt(index + 1) !== "|");
    } else {
      word = `${word ?? ""}${char}`;
    }
  }
  endSegment();
  return segments;
}

/** Index of the `)` that closes the `(` at `open`, or the end of the text when none does. */
function closingParen(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text.charAt(index) === "(") depth += 1;
    else if (text.charAt(index) === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return text.length;
}

/** End index (exclusive) of the double-parenthesised span whose "((" starts at at. */
function doubleParenEnd(text: string, at: number): number {
  let depth = 2;
  for (let index = at + 2; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return text.length;
}

/** Command substitutions inside arithmetic: the arithmetic runs no command, but $( ) inside does. */
function arithmeticSubstitutions(text: string): string[] {
  const found: string[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const next = text.charAt(index + 1);
    if (text.charAt(index) === "$" && next === "(" && text.charAt(index + 2) !== "(") {
      const close = closingParen(text, index + 1);
      found.push(text.slice(index + 2, close));
      index = close;
    }
  }
  return found;
}

/** An arithmetic expansion or command at at (its first "("), and the substitutions it runs. */
function readArithmetic(text: string, at: number): { end: number; embedded: string[] } {
  const end = doubleParenEnd(text, at);
  return { end, embedded: arithmeticSubstitutions(text.slice(at + 2, Math.max(at + 2, end - 2))) };
}

function skipBlanks(text: string, from: number): number {
  let at = from;
  while (text.charAt(at) === " " || text.charAt(at) === "\t") at += 1;
  return at;
}

/** A heredoc delimiter word, with its quotes and backslashes removed, and where it ends. */
function readHeredocWord(text: string, start: number): { word: string; end: number } {
  let word = "";
  let at = start;
  while (at < text.length && !/[\s;&|()<>`]/.test(text.charAt(at))) {
    const char = text.charAt(at);
    if (char === "'" || char === '"') {
      const close = text.indexOf(char, at + 1);
      const end = close === -1 ? text.length : close;
      word += text.slice(at + 1, end);
      at = end + 1;
    } else if (char === "\\") {
      word += text.charAt(at + 1);
      at += 2;
    } else {
      word += char;
      at += 1;
    }
  }
  return { word, end: at };
}

/**
 * Reads the bodies of the heredocs opened on the line ending at `newlineAt`, one after another, each
 * up to its delimiter line (leading tabs ignored for `<<-`). Returns the index to resume at: the
 * newline that ends the last delimiter line, less one so the caller's loop reaches it.
 */
function readHeredocBodies(
  text: string,
  newlineAt: number,
  heredocs: PendingHeredoc[],
  segments: ShellSegment[],
): number {
  let at = newlineAt + 1;
  let resume = text.length;
  for (const doc of heredocs) {
    const body: string[] = [];
    while (at < text.length) {
      const lineEnd = text.indexOf("\n", at);
      const stop = lineEnd === -1 ? text.length : lineEnd;
      const line = text.slice(at, stop).replace(/\r$/, "");
      const compared = doc.stripTabs ? line.replace(/^\t+/, "") : line;
      at = stop + 1;
      resume = stop;
      if (compared === doc.delimiter) break;
      body.push(line);
    }
    if (heredocRunsShell(doc.target, segments)) doc.target.embedded.push(body.join("\n"));
  }
  return resume - 1;
}

/** Whether these words run shell text from stdin: a shell with no -c text and no script. */
function shellRunsStdin(words: string[]): boolean {
  const [head = "", ...args] = unwrapCommand(words);
  return (
    SHELL_NAMES.has(commandName(head)) &&
    !args.some((arg) => /^-[a-z]*c[a-z]*$/.test(arg)) &&
    positionals(args).every((arg) => arg === "-")
  );
}

/** The words of an ssh remote command, split the way the remote shell splits it. */
function remoteWords(remote: string[]): string[] {
  return remote
    .join(" ")
    .split(/[ \t]+/)
    .filter((word) => word !== "");
}

/**
 * Whether a command runs shell text from its stdin: a shell with no -c text and no script, ssh with
 * no remote command (its stdin is the remote shell's input), or a docker exec of such a shell.
 */
function runsStdin(words: string[]): boolean {
  const [head = "", ...args] = unwrapCommand(words);
  const name = commandName(head);
  if (name === "ssh") {
    const remote = afterHost(args);
    return remote.length > 0 ? shellRunsStdin(remoteWords(remote)) : !sshRunsNoCommand(args);
  }
  if (name === "docker" || name === "docker-compose")
    return shellRunsStdin(dockerExecCommand(name, args));
  return shellRunsStdin(words);
}

/**
 * Whether a heredoc body is shell text: the stdin of a shell, the remote command of ssh, or the
 * input of a shell a pipe chain feeds (cat <<EOF | tee f | bash). A body written for cat or a
 * file is data.
 */
function heredocRunsShell(segment: ShellSegment, segments: ShellSegment[]): boolean {
  if (runsStdin(segment.words)) return true;
  let index = segments.indexOf(segment);
  if (index < 0) return false;
  while (segments[index]?.piped === true) {
    index += 1;
    const next = segments[index];
    if (next === undefined) return false;
    if (runsStdin(next.words)) return true;
  }
  return false;
}
