// @vitest-environment jsdom

import { HTML_VIEWER_PATH } from "@rakazo/contracts/content-security-policy";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatVisualFrame } from "./chat-visual";

const opened = vi.hoisted(() => vi.fn());

vi.mock("@lingui/react/macro", () => {
  const t = (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values);
  return { Trans: ({ children }: { children: ReactNode }) => children, useLingui: () => ({ t }) };
});
vi.mock("@rakazo/chat-ui/web", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/chat-ui/web")>()),
  useExternalLinkOpener: () => ({ open: opened, dialog: null }),
}));

const FRAGMENT = '<ol><li class="step">One</li></ol>';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.documentElement.removeAttribute("data-theme");
});

async function draw(source = FRAGMENT) {
  await act(async () => {
    root.render(<ChatVisualFrame source={source} fallback={<pre>code</pre>} />);
  });
  const iframe = container.querySelector("iframe");
  if (!iframe?.contentWindow) throw new Error("visual frame missing");
  return iframe;
}

/** Sends a message the way the viewer shell forwards one from the visual's frame. */
async function fromFrame(iframe: HTMLIFrameElement, data: object) {
  await act(async () => {
    const event = new MessageEvent("message", { data });
    Object.defineProperty(event, "source", { value: iframe.contentWindow });
    window.dispatchEvent(event);
  });
}

describe("chat visual frame", () => {
  it("draws the fragment in the viewer shell's sandbox, with no same-origin access", async () => {
    const iframe = await draw();
    expect(iframe.getAttribute("src")).toBe(HTML_VIEWER_PATH);
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.getAttribute("sandbox")).not.toMatch(/same-origin|top-navigation|popups|forms/);
  });

  it("keeps the code block until the visual reports its height, then sizes the frame to it", async () => {
    const iframe = await draw();
    expect(container.querySelector("pre")?.textContent).toBe("code");
    await fromFrame(iframe, { type: "rakazo-page:height", height: 132.4 });
    expect(container.querySelector("pre")).toBeNull();
    expect(
      container.querySelector<HTMLElement>("[data-testid='chat-visual'] > div")?.style.height,
    ).toBe("133px");
  });

  it("ignores a height that is not a number", async () => {
    const iframe = await draw();
    await fromFrame(iframe, { type: "rakazo-page:height", height: "tall" });
    expect(container.querySelector("pre")?.textContent).toBe("code");
  });

  it("opens a link only for a fresh click in the frame, once per click", async () => {
    const iframe = await draw();
    await fromFrame(iframe, { type: "rakazo-page:open-link", url: "https://example.com/a" });
    expect(opened).not.toHaveBeenCalled();
    await fromFrame(iframe, {
      type: "rakazo-page:open-link",
      url: "https://example.com/a",
      gesture: "key:1",
    });
    expect(opened).not.toHaveBeenCalled();
    iframe.focus();
    await fromFrame(iframe, {
      type: "rakazo-page:open-link",
      url: "https://example.com/a",
      gesture: "key:1",
    });
    await fromFrame(iframe, {
      type: "rakazo-page:open-link",
      url: "https://example.com/a",
      gesture: "key:1",
    });
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledWith("https://example.com/a");
  });

  it("opens a mailto link from a click in the frame", async () => {
    const iframe = await draw();
    iframe.focus();
    await fromFrame(iframe, {
      type: "rakazo-page:open-link",
      url: "mailto:team@example.com",
      gesture: "key:3",
    });
    expect(opened).toHaveBeenCalledWith("mailto:team@example.com");
  });

  it("never opens an address that is not http or https", async () => {
    const iframe = await draw();
    iframe.focus();
    await fromFrame(iframe, {
      type: "rakazo-page:open-link",
      url: "javascript:alert(1)",
      gesture: "key:2",
    });
    expect(opened).not.toHaveBeenCalled();
  });

  it("sends the fragment again in the new theme when the app's theme changes", async () => {
    const iframe = await draw();
    await act(async () => {
      iframe.dispatchEvent(new Event("load"));
    });
    const post = vi
      .spyOn(iframe.contentWindow as Window, "postMessage")
      .mockImplementation(() => {});
    await act(async () => {
      document.documentElement.dataset.theme = "light";
    });
    expect(post).toHaveBeenCalled();
    const [shown] = post.mock.calls.at(-1) ?? [];
    expect(String(shown)).toContain("color-scheme: light");
    expect(String(shown)).toContain(FRAGMENT);
  });
});
