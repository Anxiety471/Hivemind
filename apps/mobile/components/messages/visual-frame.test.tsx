// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VisualFrame } from "./visual-frame";

const native = vi.hoisted(() => ({
  webview: undefined as
    | {
        source: { html: string; baseUrl: string };
        onMessage: (event: { nativeEvent: { data: string } }) => void;
        onShouldStartLoadWithRequest: (request: { url: string }) => boolean;
      }
    | undefined,
  openLink: vi.fn(),
}));

vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode; style?: unknown }) =>
    createElement("div", null, props.children),
  StyleSheet: { create: <T,>(styles: T) => styles },
}));
vi.mock("react-native-webview", () => ({
  WebView: (props: typeof native.webview) => {
    native.webview = props;
    return createElement("web-view");
  },
}));
vi.mock("@rakazo/chat-ui/native", () => ({
  useNativeLinkConfirm: () => native.openLink,
}));

const palette = {
  background: "#ffffff",
  foreground: "#0a0a0a",
  card: "#ffffff",
  muted: "#f4f4f4",
  mutedForeground: "#666666",
  border: "#e5e5e5",
  primary: "#111111",
  primaryForeground: "#ffffff",
  success: "#00ba69",
  destructive: "#ff0000",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(VisualFrame, {
        source: "<ol><li>One</li></ol>",
        // The palette is typed as the app's full ColorTokens; the frame reads only these names.
        palette: palette as never,
        colorScheme: "light",
        fallback: createElement("pre", null, "code"),
      }),
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  native.webview = undefined;
});

function post(data: unknown) {
  act(() => {
    native.webview?.onMessage({ nativeEvent: { data: JSON.stringify(data) } });
  });
}

describe("mobile visual frame", () => {
  it("loads the visual under the sandboxed document policy", () => {
    expect(native.webview?.source.html).toContain("Content-Security-Policy");
    expect(native.webview?.source.html).toContain("<ol><li>One</li></ol>");
  });

  it("keeps the code block until the visual reports its height", () => {
    expect(container.querySelector("pre")?.textContent).toBe("code");
    post({ type: "rakazo-page:height", height: 90 });
    expect(container.querySelector("pre")).toBeNull();
  });

  it("opens a tapped https link through the app's link prompt, on any platform", () => {
    post({ type: "rakazo-page:open-link", url: "https://example.com/a" });
    expect(native.openLink).toHaveBeenCalledWith("https://example.com/a");
  });

  it("opens a mailto link through the same prompt", () => {
    post({ type: "rakazo-page:open-link", url: "mailto:team@example.com" });
    expect(native.openLink).toHaveBeenCalledWith("mailto:team@example.com");
  });

  it("opens nothing for other schemes or other message types", () => {
    post({ type: "rakazo-page:open-link", url: "javascript:alert(1)" });
    post({ type: "rakazo-page:copy", id: "x", text: "copied" });
    post({ type: "rakazo-page:open-link", url: 42 });
    expect(native.openLink).not.toHaveBeenCalled();
  });

  it("ignores a message that is not JSON", () => {
    act(() => {
      native.webview?.onMessage({ nativeEvent: { data: "<p>not json" } });
    });
    expect(native.openLink).not.toHaveBeenCalled();
    expect(container.querySelector("pre")?.textContent).toBe("code");
  });

  it("refuses every navigation, and never navigates to a link itself", () => {
    expect(native.webview?.onShouldStartLoadWithRequest({ url: "about:blank" })).toBe(true);
    expect(native.webview?.onShouldStartLoadWithRequest({ url: "https://example.com/a" })).toBe(
      false,
    );
    expect(native.openLink).not.toHaveBeenCalled();
  });
});
