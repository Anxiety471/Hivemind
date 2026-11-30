import { VisualFrameContext } from "@rakazo/chat-ui/web";
import type { ReactNode } from "react";
import { lazyComponent } from "../../lib/platform/preload-recovery";

// The frame's code loads the first time a reply carries a visual, never with the chat.
const ChatVisualFrame = lazyComponent(() =>
  import("./chat-visual").then((module) => module.ChatVisualFrame),
);

export function ChatVisualProvider({ children }: { children: ReactNode }) {
  return (
    <VisualFrameContext.Provider value={ChatVisualFrame}>{children}</VisualFrameContext.Provider>
  );
}
