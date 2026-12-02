/**
 * Prod guard: shell commands that change a live service or a live file. The check reads the command
 * text only, so it catches the commands a bot writes plainly and not an encoded or otherwise hidden
 * payload. Each class has a stable name; it is recorded as `prod-guard:<class>` on the effect.
 */

/** The live deploy tree: a write under it changes what production runs. */
const LIVE_DEPLOY_TREE = "/home/hitori/hivemind";
const PROTECTED_DIRECTORIES = ["/etc", "/opt", "/var/www", LIVE_DEPLOY_TREE];
const PROTECTED_NAME_PREFIXES = ["/var/lib/rakazo-"];

const SYSTEMCTL_CHANGES = new Set([
  "restart",
  "try-restart",
  "reload-or-restart",
  "start",
  "stop",
  "reload",
  "kill",
  "enable",
  "disable",
  "mask",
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
const DOCKER_CHANGES = new Set(["restart", "stop", "rm", "start"]);
const COMPOSE_CHANGES = new Set(["up", "down"]);
const DOCKER_VALUE_FLAGS = new Set([
  "-H",
  "--host",
  "-c",
  "--context",
  "-l",
  "--log-level",
  "--config",
  "-f",
  "--file",
  "-p",
  "--project-name",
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
/** Commands whose written file a later run of it executes: a script path is classified too. */
const SCRIPT_RUNNERS = new Set(["bash", "sh", "zsh", "dash", "python", "python3"]);
const MAX_NESTING = 4;

export const PROD_GUARD_CLASSES = [
  "systemctl",
  "nginx-reload",
  "docker",
  "package-manager",
  "protected-write",
] as const;
export type ProdGuardClass = (typeof PROD_GUARD_CLASSES)[number];

/** Triggers where a person is there to answer a card. Every other trigger has nobody to ask. */
const PERSON_ANSWERABLE_TRIGGERS = new Set(["user", "bot_message", "call_end", "follow_up"]);

export function runTriggerCanAsk(trigger: string): boolean {
  return PERSON_ANSWERABLE_TRIGGERS.has(trigger);
}

/** The `reviewReason` stored on the effect and shown on its card. */
export function prodGuardReason(guardClass: string): string {
  return `prod-guard:${guardClass}`;
}

export interface ShellInspection {
  /** The first protected class the command (or a payload it runs) matches. */
  guard?: string;
  /** Script paths the command runs, for the caller to match against files the run wrote. */
  scripts: string[];
}

/** Classifies a shell command text, including ssh and `sh -c` payloads and command chains. */
export function inspectShellCommand(command: string): ShellInspection {
  const inspection: ShellInspection = { scripts: [] };
  inspectText(command, 0, inspection);
  return inspection;
}

/** The protected class of a shell command text, or undefined when none matches. */
export function prodGuardClass(command: string): string | undefined {
  return inspectShellCommand(command).guard;
}

/** Whether a script path a command runs names a file a run wrote at `writtenPath`. */
export function shellScriptMatches(script: string, writtenPath: string): boolean {
  const run = script.replace(/^\.\//, "");
  const written = writtenPath.replace(/^\.\//, "");
  return run === written || run.endsWith(`/${written}`) || written.endsWith(`/${run}`);
}

function inspectText(text: string, depth: number, out: ShellInspection): void {
  if (depth > MAX_NESTING) return;
  for (const segment of shellSegments(text)) {
    const words = unwrapCommand(segment.words);
    const [head = "", ...args] = words;
    const name = commandName(head);
    for (const target of [...segment.redirects, ...writeTargets(name, args)]) {
      if (isProtectedPath(target)) flag(out, "protected-write");
    }
    if (
      name === "systemctl" &&
      SYSTEMCTL_CHANGES.has(positionals(args, SYSTEMCTL_VALUE_FLAGS)[0] ?? "")
    ) {
      flag(out, "systemctl");
    }
    if (
      name === "nginx" &&
      args.some((arg, index) => arg === "-s" && args[index + 1] === "reload")
    ) {
      flag(out, "nginx-reload");
    }
    if (name === "docker" || name === "docker-compose") inspectDocker(name, args, out);
    if (PACKAGE_MANAGERS.has(name) && PACKAGE_CHANGES.has(positionals(args)[0] ?? "")) {
      flag(out, "package-manager");
    }
    if (name === "dpkg" && args.some((arg) => DPKG_CHANGE_FLAGS.has(arg)))
      flag(out, "package-manager");
    if (name === "ssh") {
      const host = afterHost(args);
      if (host.length > 0) inspectText(host.join(" "), depth + 1, out);
    }
    if (SCRIPT_RUNNERS.has(name) || name === "source" || name === ".") {
      inspectRunner(args, depth, out);
    } else if (head.startsWith("/") || head.startsWith("./") || head.startsWith("../")) {
      out.scripts.push(head);
    }
  }
}

function inspectDocker(name: string, args: string[], out: ShellInspection): void {
  const operands = positionals(args, DOCKER_VALUE_FLAGS);
  const [first = "", second = ""] = name === "docker" ? operands : ["compose", operands[0] ?? ""];
  if (DOCKER_CHANGES.has(first)) flag(out, "docker");
  if (first === "compose" && COMPOSE_CHANGES.has(second)) flag(out, "docker");
}

/** A shell or interpreter runs its `-c` payload, or the script file it is given. */
function inspectRunner(args: string[], depth: number, out: ShellInspection): void {
  const commandFlag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
  const payload = args[commandFlag + 1];
  if (commandFlag >= 0 && payload !== undefined) {
    inspectText(payload, depth + 1, out);
    return;
  }
  const script = positionals(args)[0];
  if (script !== undefined && script !== "-") out.scripts.push(script);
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

/** Destinations a command writes: the last operand of cp/mv/install, every operand of tee. */
function writeTargets(name: string, args: string[]): string[] {
  const operands = positionals(args);
  if (name === "tee") return operands;
  if (name === "sed") return args.some(isInPlaceFlag) ? operands : [];
  if (name === "cp" || name === "mv" || name === "install") {
    const targetDirectory = args.some(
      (arg) => arg === "-t" || arg.startsWith("--target-directory"),
    );
    return targetDirectory ? operands : operands.slice(-1);
  }
  return [];
}

function isInPlaceFlag(arg: string): boolean {
  return arg === "--in-place" || /^-[^-]*i/.test(arg);
}

function isProtectedPath(raw: string): boolean {
  if (!raw.startsWith("/")) return false;
  const resolved = normalizePath(raw);
  return (
    PROTECTED_DIRECTORIES.some((dir) => resolved === dir || resolved.startsWith(`${dir}/`)) ||
    PROTECTED_NAME_PREFIXES.some((prefix) => resolved.startsWith(prefix))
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

interface ShellSegment {
  words: string[];
  /** Targets of `>` and `>>` redirections in the segment. */
  redirects: string[];
}

/** Splits shell text into simple commands on operators, honouring quotes and escapes. */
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
