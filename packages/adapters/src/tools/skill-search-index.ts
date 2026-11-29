import { parseSkillMd } from "@rakazo/core";
import type { SearchableSkill, SkillMatchField } from "./skill-search.js";
import { stemToken } from "./tool-search.js";

const CJK_RUN_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+/g;
const HEADING_RE = /^#{1,4}\s+(.+)$/gm;

export function normalizePhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function appendCjkGrams(segment: string, out: string[]): void {
  const chars = [...segment];
  if (chars.length === 1) {
    out.push(chars[0]!);
    return;
  }
  for (let i = 0; i < chars.length - 1; i += 1) {
    out.push(`${chars[i]!}${chars[i + 1]!}`);
  }
}

/**
 * Tokenize prose, code identifiers (camelCase, snake_case, kebab-case), paths, and CJK runs.
 */
export function tokenizeSkillText(text: string): string[] {
  if (!text) return [];
  const splitCamel = text
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2");
  const rawParts = splitCamel
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const tokens: string[] = [];
  for (const part of rawParts) {
    CJK_RUN_RE.lastIndex = 0;
    if (!CJK_RUN_RE.test(part)) {
      tokens.push(part);
      continue;
    }
    let lastIndex = 0;
    CJK_RUN_RE.lastIndex = 0;
    for (const match of part.matchAll(CJK_RUN_RE)) {
      const idx = match.index ?? 0;
      if (idx > lastIndex) {
        tokens.push(part.slice(lastIndex, idx));
      }
      appendCjkGrams(match[0], tokens);
      lastIndex = idx + match[0].length;
    }
    if (lastIndex < part.length) {
      tokens.push(part.slice(lastIndex));
    }
  }
  return tokens;
}

/** Bounded Damerau-Levenshtein (optimal string alignment) distance. */
export function damerauLevenshtein(a: string, b: string, maxDist: number): number {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  let prev2: number[] = [];
  let prev1 = Array.from({ length: lenB + 1 }, (_, j) => j);

  for (let i = 1; i <= lenA; i += 1) {
    const curr = new Array<number>(lenB + 1);
    curr[0] = i;
    const chA = a[i - 1]!;
    for (let j = 1; j <= lenB; j += 1) {
      const chB = b[j - 1]!;
      const cost = chA === chB ? 0 : 1;
      let val = Math.min(curr[j - 1]! + 1, prev1[j]! + 1, prev1[j - 1]! + cost);
      if (i > 1 && j > 1 && chA === b[j - 2] && a[i - 2] === chB) {
        val = Math.min(val, prev2[j - 2]! + cost);
      }
      curr[j] = val;
    }
    prev2 = prev1;
    prev1 = curr;
  }
  return prev1[lenB]!;
}

export interface IndexedToken {
  raw: string;
  stem: string;
}

function toIndexedTokens(tokens: readonly string[]): IndexedToken[] {
  return tokens.map((raw) => ({ raw, stem: stemToken(raw) }));
}

/** For each token, the positions (heading, section, or line) whose tokens include it. */
function positionsByToken(lists: readonly (readonly string[])[]): Map<string, number[]> {
  const index = new Map<string, number[]>();
  lists.forEach((tokens, position) => {
    for (const raw of new Set(tokens)) {
      const positions = index.get(raw);
      if (positions) positions.push(position);
      else index.set(raw, [position]);
    }
  });
  return index;
}

function stringListFromUnknown(value: unknown): string[] {
  if (typeof value === "string") {
    return value
      .split(/[,\n]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) =>
      typeof entry === "string" && entry.trim() ? [entry.trim()] : [],
    );
  }
  return [];
}

function extractSkillSections(skill: SearchableSkill): {
  aliases: string[];
  triggerPhrases: string[];
  headings: string[];
  headingSections: string[];
  cleanBody: string;
  bodyLines: string[];
} {
  const parsed = parseSkillMd(skill.content);
  const frontmatter = "error" in parsed ? {} : parsed.frontmatter;
  const rawBody = "error" in parsed ? skill.content : parsed.body;

  const aliases = stringListFromUnknown(frontmatter.aliases);
  const triggerPhrases = [
    ...stringListFromUnknown(frontmatter.tags),
    ...stringListFromUnknown(frontmatter.triggers),
    ...stringListFromUnknown(frontmatter.keywords),
    ...stringListFromUnknown(frontmatter.whenToUse),
    ...stringListFromUnknown(frontmatter["when-to-use"]),
    ...stringListFromUnknown(frontmatter.category),
    ...(skill.whenToUse?.trim() ? [skill.whenToUse.trim()] : []),
  ];

  // Strip raw URLs and markdown fence markers so noisy URL hashes don't distort body length/IDF.
  const cleanBody = rawBody.replace(/```[^\n]*\n?/g, "\n").replace(/https?:\/\/\S+/gi, " ");
  const rawLines = cleanBody.split(/\r?\n/);

  const headings: string[] = [];
  const headingSections: string[] = [];
  let currentSectionLines: string[] = [];
  for (const rawLine of rawLines) {
    HEADING_RE.lastIndex = 0;
    const match = HEADING_RE.exec(rawLine.trim());
    if (match?.[1]) {
      if (headings.length > 0) {
        headingSections.push(currentSectionLines.join(" "));
      }
      headings.push(match[1].trim());
      currentSectionLines = [];
      continue;
    }
    if (headings.length > 0 && rawLine.trim()) {
      currentSectionLines.push(rawLine.trim());
    }
  }
  if (headings.length > 0) {
    headingSections.push(currentSectionLines.join(" "));
  }

  const bodyLines = rawLines.map((line) => line.trim()).filter(Boolean);

  return { aliases, triggerPhrases, headings, headingSections, cleanBody, bodyLines };
}

interface SkillIndex {
  normalizedNames: Set<string>;
  normalizedTriggers: Set<string>;
  headings: string[];
  headingIndex: Map<string, number[]>;
  headingSectionIndex: Map<string, number[]>;
  /** Body lines worth quoting as a snippet, and where each token appears among them. */
  bodyLines: string[];
  bodyLineIndex: Map<string, number[]>;
  fields: Record<SkillMatchField, IndexedToken[]>;
  /** Occurrences of each token per field. */
  fieldCounts: Record<SkillMatchField, Map<string, number>>;
  /** Every distinct token of the skill, the candidates query terms are matched against. */
  vocabulary: IndexedToken[];
  allTokens: Set<string>;
  highSignalPhrase: string;
  bodyPhrase: string;
}

export interface IndexedSkill extends SkillIndex {
  skill: SearchableSkill;
}

function buildSkillIndex(skill: SearchableSkill): SkillIndex {
  const { aliases, triggerPhrases, headings, headingSections, cleanBody, bodyLines } =
    extractSkillSections(skill);
  const nameRawTokens = tokenizeSkillText([skill.name, ...aliases].join(" "));
  const triggerRawTokens = tokenizeSkillText(triggerPhrases.join(" "));
  const descRawTokens = tokenizeSkillText(skill.description);
  const headingLinesTokens = headings.map((heading) => tokenizeSkillText(heading));
  const headingSectionRawTokens = headingSections.map((section) => tokenizeSkillText(section));
  const headingRawTokens = headingLinesTokens.flat();
  const fileRawTokens = tokenizeSkillText((skill.filePaths ?? []).join(" "));
  const bodyRawTokens = tokenizeSkillText(cleanBody);

  const fields: Record<SkillMatchField, IndexedToken[]> = {
    name: toIndexedTokens(nameRawTokens),
    triggers: toIndexedTokens(triggerRawTokens),
    description: toIndexedTokens(descRawTokens),
    headings: toIndexedTokens(headingRawTokens),
    files: toIndexedTokens(fileRawTokens),
    body: toIndexedTokens(bodyRawTokens),
  };
  const fieldCounts = {} as Record<SkillMatchField, Map<string, number>>;
  const vocabulary = new Map<string, IndexedToken>();
  for (const [field, tokens] of Object.entries(fields) as [SkillMatchField, IndexedToken[]][]) {
    const counts = new Map<string, number>();
    for (const token of tokens) {
      counts.set(token.raw, (counts.get(token.raw) ?? 0) + 1);
      vocabulary.set(token.raw, token);
    }
    fieldCounts[field] = counts;
  }
  const snippetLines = bodyLines.filter((line) => !line.startsWith("---"));
  const snippetLineTokens = snippetLines.map((line) => tokenizeSkillText(line));
  for (const raw of [...headingSectionRawTokens, ...snippetLineTokens].flat()) {
    if (!vocabulary.has(raw)) vocabulary.set(raw, { raw, stem: stemToken(raw) });
  }

  const allTokens = new Set<string>();
  for (const tokens of Object.values(fields)) {
    for (const token of tokens) {
      allTokens.add(token.raw);
      allTokens.add(token.stem);
    }
  }

  const normalizedNames = new Set([skill.name, ...aliases].map(normalizePhrase).filter(Boolean));
  const normalizedTriggers = new Set(triggerPhrases.map(normalizePhrase).filter(Boolean));

  return {
    normalizedNames,
    normalizedTriggers,
    headings,
    headingIndex: positionsByToken(headingLinesTokens),
    headingSectionIndex: positionsByToken(headingSectionRawTokens),
    bodyLines: snippetLines,
    bodyLineIndex: positionsByToken(snippetLineTokens),
    fields,
    fieldCounts,
    vocabulary: [...vocabulary.values()],
    allTokens,
    highSignalPhrase: [
      ...nameRawTokens,
      ...triggerRawTokens,
      ...descRawTokens,
      ...headingRawTokens,
    ].join(" "),
    bodyPhrase: bodyRawTokens.join(" "),
  };
}

/** Indexes outlive a turn: the same skills are matched on every turn of every run. */
const SKILL_INDEX_CACHE_MAX = 512;
const skillIndexCache = new Map<string, { signature: string; index: SkillIndex }>();

export function indexSkill(skill: SearchableSkill): IndexedSkill {
  const signature = [
    skill.name,
    skill.description,
    skill.whenToUse ?? "",
    ...(skill.filePaths ?? []),
    skill.content,
  ].join("\u0000");
  const cached = skillIndexCache.get(skill.id);
  let index: SkillIndex;
  if (cached && cached.signature === signature) {
    index = cached.index;
    skillIndexCache.delete(skill.id);
  } else {
    index = buildSkillIndex(skill);
  }
  skillIndexCache.set(skill.id, { signature, index });
  if (skillIndexCache.size > SKILL_INDEX_CACHE_MAX) {
    const oldest = skillIndexCache.keys().next().value;
    if (oldest !== undefined) skillIndexCache.delete(oldest);
  }
  return { ...index, skill };
}
