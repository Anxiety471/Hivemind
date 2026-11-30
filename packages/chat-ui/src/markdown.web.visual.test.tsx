// @vitest-environment jsdom

import type { ComponentType, ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VisualFrameProps } from "./markdown.web";
import { ChatMarkdown, VisualFrameContext } from "./markdown.web";

// Stands in for the app's frame, recording the source it was handed.
function ProbeVisual({ source, fallback }: VisualFrameProps): ReactNode {
  return createElement("visual-probe", { "data-source": source }, fallback);
}

let container: HTMLDivElement;
let root: Root;

async function render(markdown: string, streaming = false) {
  await act(async () => {
    root.render(
      <VisualFrameContext.Provider value={ProbeVisual as ComponentType<VisualFrameProps>}>
        <ChatMarkdown streaming={streaming}>{markdown}</ChatMarkdown>
      </VisualFrameContext.Provider>,
    );
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  vi.unstubAllGlobals();
  container.remove();
});

describe("web markdown visuals", () => {
  it("hands a closed visual fence to the frame, with its code as the fallback", async () => {
    await render("Steps\n\n```visual\n<ol><li>One</li></ol>\n```\n\nAfter");
    const probe = container.querySelector("visual-probe");
    expect(probe?.getAttribute("data-source")).toBe("<ol><li>One</li></ol>");
    expect(probe?.textContent).toContain("<ol><li>One</li></ol>");
  });

  it("keeps the code block while the fence is still open", async () => {
    await render("```visual\n<ol><li>One</li>", true);
    expect(container.querySelector("visual-probe")).toBeNull();
    expect(container.textContent).toContain("<ol><li>One</li>");
  });

  it("draws a visual once its streamed fence closes", async () => {
    await render("```visual\n<p>Done</p>\n```", true);
    expect(container.querySelector("visual-probe")).not.toBeNull();
  });

  it("leaves html, mermaid and other fences as code", async () => {
    await render("```html\n<p>x</p>\n```\n\n```ts\nconst a = 1;\n```\n\n```mermaid\n\n```");
    expect(container.querySelector("visual-probe")).toBeNull();
    expect(container.textContent).toContain("<p>x</p>");
    expect(container.textContent).toContain("const a = 1;");
  });

  it("keeps a visual as code when the app supplies no frame", async () => {
    await act(async () => {
      root.render(createElement(ChatMarkdown, null, "```visual\n<p>x</p>\n```"));
    });
    expect(container.textContent).toContain("<p>x</p>");
  });
});
