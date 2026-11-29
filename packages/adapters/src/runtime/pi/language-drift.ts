/** Han, Hiragana, Katakana and Hangul letters: the scripts a Chinese, Japanese or Korean reply uses. */
const CJK_LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_LETTERS_GLOBAL =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
/** CJK punctuation a Chinese or Japanese writer uses in place of Latin punctuation. */
const CJK_PUNCTUATION = /[，。：；！？、（）【】《》「」『』“”‘’]/gu;
const LETTER = /\p{L}/u;
const LETTERS_GLOBAL = /\p{L}/gu;

/** A reply is drifting only with at least this many CJK characters, so a short Chinese term does not count. */
export const LANGUAGE_DRIFT_MIN_CJK_UNITS = 10;
/** ... and only when CJK makes up at least this share of the reply's letters and CJK punctuation. */
export const LANGUAGE_DRIFT_MIN_CJK_SHARE = 0.2;

export interface LanguageDriftMeasure {
  /** CJK letters plus CJK punctuation in the visible prose. */
  readonly cjkUnits: number;
  /** `cjkUnits` over all letters plus CJK punctuation, from 0 to 1. */
  readonly cjkShare: number;
}

/**
 * The prose a reader sees: fenced and inline code, URLs and markdown link targets are
 * removed, so IDs, file names and quoted paths cannot make a reply look like another language.
 */
export function visibleProse(text: string): string {
  return text
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, " ")
    .replace(/(`+)[^\n]*?\1/g, " ")
    .replace(/\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "]")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, " ");
}

/** Measures how much of a reply's visible prose is CJK. */
export function measureCjkShare(text: string): LanguageDriftMeasure {
  const prose = visibleProse(text);
  const cjkLetters = prose.match(CJK_LETTERS_GLOBAL)?.length ?? 0;
  const punctuation = prose.match(CJK_PUNCTUATION)?.length ?? 0;
  const letters = prose.match(LETTERS_GLOBAL)?.length ?? 0;
  const cjkUnits = cjkLetters + punctuation;
  const total = letters + punctuation;
  return { cjkUnits, cjkShare: total === 0 ? 0 : cjkUnits / total };
}

/**
 * The reply is in a language the person did not write in. Returns undefined when the user's
 * language is unknown (no letters in their message) or the user wrote CJK themselves.
 */
export function detectLanguageDrift(
  reply: string,
  userMessageText: string | undefined,
): LanguageDriftMeasure | undefined {
  if (!userMessageText || !LETTER.test(userMessageText)) return undefined;
  if (CJK_LETTER.test(userMessageText)) return undefined;
  const measure = measureCjkShare(reply);
  if (measure.cjkUnits < LANGUAGE_DRIFT_MIN_CJK_UNITS) return undefined;
  if (measure.cjkShare < LANGUAGE_DRIFT_MIN_CJK_SHARE) return undefined;
  return measure;
}
