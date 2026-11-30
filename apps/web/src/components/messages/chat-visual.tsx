import { useLingui } from "@lingui/react/macro";
import type { VisualTheme } from "@rakazo/chat-ui/visual";
import { VISUAL_THEME_VARIABLES, visualDocument, visualHeight } from "@rakazo/chat-ui/visual";
import type { VisualFrameProps } from "@rakazo/chat-ui/web";
import { useExternalLinkOpener } from "@rakazo/chat-ui/web";
import { pageLinkRequest } from "@rakazo/core";
import type { RefObject } from "react";
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { SandboxedHtmlViewer } from "./SandboxedHtmlViewer";

let lastTheme: VisualTheme | undefined;

function sameTheme(a: VisualTheme, b: VisualTheme): boolean {
  return (
    a.appearance === b.appearance && VISUAL_THEME_VARIABLES.every((name) => a[name] === b[name])
  );
}

/**
 * The app's live colours and fonts, read from the page so every palette and theme matches. The
 * same object comes back while nothing changed, so the store's snapshot is stable.
 */
function readVisualTheme(): VisualTheme {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  // Only the appearance is set here; every variable is filled in from the page just below.
  const next = { appearance: root.dataset.theme === "light" ? "light" : "dark" } as VisualTheme;
  for (const name of VISUAL_THEME_VARIABLES) {
    next[name] = style.getPropertyValue(`--${name}`).trim();
  }
  if (lastTheme && sameTheme(lastTheme, next)) return lastTheme;
  lastTheme = next;
  return next;
}

function subscribeVisualTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-palette", "style", "class"],
  });
  return () => observer.disconnect();
}

/**
 * A ```visual fence drawn in the viewer shell's sandboxed frame: no network, no same-origin
 * access, and the bot's fragment written against the app's theme variables. The fence stays a
 * code block until the frame reports its height. A link opens through the external-link prompt,
 * and only for a click made in this frame.
 */
export function ChatVisualFrame({ source, fallback }: VisualFrameProps) {
  const { t } = useLingui();
  const theme = useSyncExternalStore(subscribeVisualTheme, readVisualTheme);
  const html = useMemo(() => visualDocument(source, theme), [source, theme]);
  const [height, setHeight] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const usedGesture = useRef<string | null>(null);
  const { open, dialog } = useExternalLinkOpener();
  const receive = useCallback(
    (data: unknown) => {
      if (!data || typeof data !== "object") return;
      const message = data as { type?: unknown; height?: unknown; gesture?: unknown };
      if (message.type === "rakazo-page:height") {
        setHeight(visualHeight(message.height));
        return;
      }
      // The shell passes a gesture only for a click or key in this frame, once per gesture.
      const { gesture } = message;
      if (typeof gesture !== "string" || gesture === usedGesture.current) return;
      if (!focusedWithin(box)) return;
      // Only an http, https or mailto link the frame asked to open passes.
      const url = pageLinkRequest(data);
      if (!url) return;
      usedGesture.current = gesture;
      open(url);
    },
    [open],
  );
  return (
    <div className="w-full" data-testid="chat-visual" ref={box}>
      {height > 0 ? null : fallback}
      <div style={{ height }} className="w-full">
        <SandboxedHtmlViewer
          html={html}
          title={t`Visual`}
          className="bg-transparent"
          onFrameMessage={receive}
        />
      </div>
      {dialog}
    </div>
  );
}

function focusedWithin(box: RefObject<HTMLDivElement | null>): boolean {
  return box.current?.contains(document.activeElement) ?? false;
}
