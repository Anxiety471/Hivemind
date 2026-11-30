import type { ColorTokens, ResolvedAppearance } from "@rakazo/ui-tokens";

/**
 * A ```visual fence: a self-contained HTML/CSS (and optional inline JS) fragment a bot writes to
 * present an answer, drawn in place in a sandboxed frame. The frame is model-authored, so nothing
 * here trusts it: no network, no same-origin, no navigation, and only the height it reports sizes it.
 */

export const VISUAL_FENCE_LANGUAGE = "visual";

/** True for a fence whose info string is `visual`. */
export function isVisualFence(info: string | undefined | null): boolean {
  return (info ?? "").trim().split(/\s+/)[0]?.toLowerCase() === VISUAL_FENCE_LANGUAGE;
}

/**
 * The page colours and fonts a visual reads as CSS variables (`var(--background)` and so on). Bots
 * write against these names, so they stay short and stable.
 */
export const VISUAL_THEME_VARIABLES = [
  "background",
  "foreground",
  "card",
  "muted",
  "muted-foreground",
  "border",
  "primary",
  "primary-foreground",
  "success",
  "destructive",
  "font-sans",
  "font-mono",
] as const;

export type VisualThemeVariable = (typeof VISUAL_THEME_VARIABLES)[number];

export type VisualTheme = {
  appearance: ResolvedAppearance;
} & Record<VisualThemeVariable, string>;

/** The tallest a visual may draw; a taller one is clipped rather than given an inner scrollbar. */
export const MAX_VISUAL_HEIGHT = 1600;

/** A height a visual reported, kept to a sane whole-pixel range whatever the document sends. */
export function visualHeight(height: unknown): number {
  return typeof height === "number" && Number.isFinite(height)
    ? Math.min(Math.max(Math.ceil(height), 0), MAX_VISUAL_HEIGHT)
    : 0;
}

/** The variables for a native palette; the mobile WebView reads these, not a stylesheet. */
export function visualThemeFromPalette(
  palette: ColorTokens,
  appearance: ResolvedAppearance,
): VisualTheme {
  return {
    appearance,
    background: palette.background,
    foreground: palette.foreground,
    card: palette.card,
    muted: palette.muted,
    "muted-foreground": palette.mutedForeground,
    border: palette.border,
    primary: palette.primary,
    "primary-foreground": palette.primaryForeground,
    success: palette.success,
    destructive: palette.destructive,
    "font-sans": "-apple-system, system-ui, sans-serif",
    "font-mono": "ui-monospace, Menlo, monospace",
  };
}

// A theme value only ever comes from the app's own stylesheet or palette; this keeps one that
// somehow contains markup or a rule break from leaving its declaration.
function themeValue(value: string): string {
  return value.replace(/[<>{};]/g, "").trim();
}

/** Lets the frame's own script tell the host its height, on the web and in a mobile WebView. */
const HEIGHT_SCRIPT = `(() => {
  const send = (message) => window.ReactNativeWebView
    ? window.ReactNativeWebView.postMessage(JSON.stringify(message))
    : parent.postMessage(message, "*");
  const measure = () => send({ type: "rakazo-page:height", height: Math.ceil(document.documentElement.getBoundingClientRect().height) });
  if (typeof ResizeObserver === "function") new ResizeObserver(measure).observe(document.documentElement);
  else addEventListener("load", measure);
  measure();
})();`;

/**
 * On the web a link click is handed to the app (the viewer shell's guard already stops the
 * navigation), which opens it through the external-link prompt. A mobile WebView opens links
 * itself, so there the script does nothing.
 */
const LINK_SCRIPT = `document.addEventListener("click", (event) => {
  if (window.ReactNativeWebView) return;
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  const url = link ? link.getAttribute("href") ?? "" : "";
  if (!link || url.startsWith("#")) return;
  parent.postMessage({ type: "rakazo-page:open-link", url }, "*");
}, true);`;

/**
 * The document a visual frame shows: the bot's fragment on a transparent page in the app's theme.
 * It carries no policy of its own; the frame's host (the viewer shell on the web, the WebView's
 * own content policy on mobile) sets the Content-Security-Policy. The scripts come before the
 * fragment, so a fragment with an unclosed tag cannot swallow them.
 */
export function visualDocument(source: string, theme: VisualTheme): string {
  const variables = VISUAL_THEME_VARIABLES.map(
    (name) => `--${name}: ${themeValue(theme[name])};`,
  ).join(" ");
  const scheme = theme.appearance === "light" ? "light" : "dark";
  return `<style>
:root { color-scheme: ${scheme}; ${variables} }
html, body { margin: 0; background: transparent; overflow: hidden; }
body { display: flow-root; color: var(--foreground); font-family: var(--font-sans); }
</style><script>${LINK_SCRIPT}</script><script>${HEIGHT_SCRIPT}</script>${source}`;
}
