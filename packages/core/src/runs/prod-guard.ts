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
/** Shells and interpreters whose script file is classified when this run wrote it. */
const SCRIPT_RUNNERS = new Set(["bash", "sh", "zsh", "dash", "python", "python3"]);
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
}

/** Classifies a shell command text, including ssh and `sh -c` payloads and command chains. */
export function inspectShellCommand(
  command: string,
  options: ShellGuardOptions = {},
): ShellInspection {
  const scan: Scan = {
    out: { scripts: [] },
    roots: (options.protectedRoots ?? DEFAULT_PROTECTED_ROOTS).map(normalizePath),
  };
  inspectText(command, 0, scan);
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

function inspectText(text: string, depth: number, scan: Scan): void {
  if (depth > MAX_NESTING) return;
  // The directory this command text has moved to with `cd`; undefined while it is unknown.
  let cwd: string | undefined;
  for (const segment of shellSegments(text)) {
    const words = unwrapCommand(segment.words);
    const [head = "", ...args] = words;
    const name = commandName(head);
    for (const target of [...segment.redirects, ...writeTargets(name, args)]) {
      const resolved = resolveFrom(cwd, target);
      if (resolved !== undefined && isProtectedPath(resolved, scan.roots)) {
        flag(scan.out, "protected-write");
      }
    }
    if (name === "cd") {
      cwd = changeDirectory(cwd, positionals(args)[0]);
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
    if (name === "docker" || name === "docker-compose") inspectDocker(name, args, scan.out);
    if (PACKAGE_MANAGERS.has(name) && PACKAGE_CHANGES.has(positionals(args)[0] ?? "")) {
      flag(scan.out, "package-manager");
    }
    if (name === "dpkg" && args.some((arg) => DPKG_CHANGE_FLAGS.has(arg)))
      flag(scan.out, "package-manager");
    if (name === "ssh") {
      const payload = afterHost(args);
      if (payload.length > 0) inspectText(payload.join(" "), depth + 1, scan);
    }
    if (SCRIPT_RUNNERS.has(name) || name === "source" || name === ".") {
      inspectRunner(args, depth, scan);
    } else if (head.startsWith("/") || head.startsWith("./") || head.startsWith("../")) {
      scan.out.scripts.push(head);
    }
  }
}

function isNginxSignal(arg: string, index: number, args: string[]): boolean {
  if (arg === "-s") return NGINX_SIGNALS.has(args[index + 1] ?? "");
  return /^-s/.test(arg) && NGINX_SIGNALS.has(arg.slice(2));
}

function inspectDocker(name: string, args: string[], out: ShellInspection): void {
  const operands = positionals(args, DOCKER_VALUE_FLAGS);
  const [first = "", second = ""] = name === "docker" ? operands : ["compose", operands[0] ?? ""];
  if (DOCKER_CHANGES.has(first)) flag(out, "docker");
  if (first === "container" && DOCKER_CHANGES.has(second)) flag(out, "docker");
  if (first === "compose" && COMPOSE_CHANGES.has(second)) flag(out, "docker");
}

/** A shell or interpreter runs its `-c` payload, or the script file it is given. */
function inspectRunner(args: string[], depth: number, scan: Scan): void {
  const commandFlag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
  const payload = args[commandFlag + 1];
  if (commandFlag >= 0 && payload !== undefined) {
    inspectText(payload, depth + 1, scan);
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

function assignmentCount(words: string[]): number {
  let count = 0;
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[count] ?? "")) count += 1;
  return count;
}

function commandName(word: string): string {
  return word.slice(word.lastIndexOf("/") + 1);
}

/**
 * Destinations a command writes. Every path operand counts for rm, tee, truncate; the mode or owner
 * of chmod and chown is not a path; the last operand counts for cp, mv, install, ln and rsync; the
 * `of=` value counts for dd.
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
      return args.some((arg) => arg.startsWith("--reference")) ? operands : operands.slice(1);
    case "chown":
      return operands.slice(1);
    case "ln": {
      const at = args.findIndex((arg) => arg === "-t" || arg === "--target-directory");
      return at >= 0 && args[at + 1] !== undefined ? [args[at + 1] ?? ""] : operands.slice(-1);
    }
    case "rsync":
      return operands.slice(-1);
    case "dd":
      return args.filter((arg) => arg.startsWith("of=")).map((arg) => arg.slice(3));
    case "sed":
      return args.some(isInPlaceFlag) ? operands : [];
    case "cp":
    case "mv":
    case "install": {
      const targetDirectory = args.some(
        (arg) => arg === "-t" || arg.startsWith("--target-directory"),
      );
      return targetDirectory ? operands : operands.slice(-1);
    }
    default:
      return [];
  }
}

function isInPlaceFlag(arg: string): boolean {
  return arg === "--in-place" || /^-[^-]*i/.test(arg);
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

function isProtectedPath(path: string, roots: readonly string[]): boolean {
  const resolved = normalizePath(path);
  return (
    roots.some(
      (root) => resolved === root || resolved.startsWith(root.endsWith("/") ? root : `${root}/`),
    ) || PROTECTED_NAME_PREFIXES.some((prefix) => resolved.startsWith(prefix))
  );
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
  /** Targets of `>` and `>>` redirections in the segment. */
  redirects: string[];
}

/** Splits shell text into simple commands on operators, honouring quotes, escapes and comments. */
function shellSegments(text: string): ShellSegment[] {
  const segments: ShellSegment[] = [];
  let segment: ShellSegment = { words: [], redirects: [] };
  let word: string | undefined;
  let quote: string | undefined;
  let redirectNext = false;

  const endWord = () => {
    if (word === undefined) return;
    (redirectNext ? segment.redirects : segment.words).push(word);
    redirectNext = false;
    word = undefined;
  };
  const endSegment = () => {
    endWord();
    redirectNext = false;
    if (segment.words.length > 0 || segment.redirects.length > 0) segments.push(segment);
    segment = { words: [], redirects: [] };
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
      } else word = `${word ?? ""}${char}`;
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
    } else if (char === ">" || char === "<") {
      // A file-descriptor number before a redirect (2>) is not a word.
      if (word !== undefined && /^\d+$/.test(word)) word = undefined;
      endWord();
      if (text.charAt(index + 1) === ">") index += 1;
      // A descriptor duplication (2>&1) names no file.
      const duplicates = text.slice(index + 1).match(/^&-?\d*/);
      if (duplicates) {
        index += duplicates[0].length;
        redirectNext = false;
      } else redirectNext = char === ">";
    } else if (";&|()`\n".includes(char)) {
      endSegment();
    } else {
      word = `${word ?? ""}${char}`;
    }
  }
  endSegment();
  return segments;
}
