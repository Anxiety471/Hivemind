import { describe, expect, it } from "vitest";
import { isVisualFence, MAX_VISUAL_HEIGHT, visualDocument, visualHeight } from "./visual";

const theme = {
  appearance: "dark" as const,
  background: "#0a0a0a",
  foreground: "#f5f5f5",
  card: "#232323",
  muted: "#232323",
  "muted-foreground": "#f5f5f5a8",
  border: "#f5f5f51a",
  primary: "#f5f5f5",
  "primary-foreground": "#121212",
  success: "#00ba69",
  destructive: "#ff6463",
  "font-sans": "Inter, sans-serif",
  "font-mono": "monospace",
};

describe("visual fences", () => {
  it("recognises only the visual language", () => {
    expect(isVisualFence("visual")).toBe(true);
    expect(isVisualFence(" Visual title=x")).toBe(true);
    expect(isVisualFence("html")).toBe(false);
    expect(isVisualFence("mermaid")).toBe(false);
    expect(isVisualFence(undefined)).toBe(false);
  });

  it("clamps a reported height to whole pixels in range", () => {
    expect(visualHeight(120.2)).toBe(121);
    expect(visualHeight(-5)).toBe(0);
    expect(visualHeight(Number.NaN)).toBe(0);
    expect(visualHeight("12")).toBe(0);
    expect(visualHeight(10_000_000)).toBe(MAX_VISUAL_HEIGHT);
  });

  it("puts the theme variables first and the fragment after the scripts", () => {
    const html = visualDocument('<p class="x">Step</p>', theme);
    expect(html).toContain("--background: #0a0a0a;");
    expect(html).toContain("--font-sans: Inter, sans-serif;");
    expect(html).toContain("color-scheme: dark");
    expect(html).toContain("rakazo-page:height");
    expect(html).toContain("rakazo-page:open-link");
    // A fragment with an unclosed tag cannot swallow the scripts, since they come first.
    expect(html.indexOf("rakazo-page:height")).toBeLessThan(html.indexOf('<p class="x">'));
    expect(html.endsWith('<p class="x">Step</p>')).toBe(true);
  });

  it("reports only a person's link taps, and stops the frame navigating itself", () => {
    const html = visualDocument("", theme);
    expect(html).toContain("event.isTrusted");
    expect(html).toContain("event.preventDefault()");
    expect(html).toContain("window.ReactNativeWebView.postMessage");
  });

  it("keeps markup and rule breaks out of a theme value", () => {
    const html = visualDocument("", { ...theme, background: "red}</style><script>alert(1)" });
    expect(html).not.toContain("</style><script>alert");
    expect(html).toContain("--background: red/style");
  });

  it("uses the light scheme for a light theme", () => {
    expect(visualDocument("", { ...theme, appearance: "light" })).toContain("color-scheme: light");
  });
});
