import type { MessageBlock } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { projectAttachments } from "./attachment-fold";

type Message = { id: string; role: string; botId?: string; blocks: MessageBlock[] };

const file = (artifactId: string, name: string, size = 10): MessageBlock => ({
  kind: "file",
  artifactId,
  name,
  mimeType: "text/html",
  size,
});
const image = (artifactId: string): MessageBlock => ({
  kind: "image",
  artifactId,
  name: `${artifactId}.png`,
  mimeType: "image/png",
});
const text = (value: string): MessageBlock => ({ kind: "text", text: value });

describe("projectAttachments", () => {
  it("moves a run's attachments under the same bot's reply, once each", () => {
    const messages: Message[] = [
      { id: "m1", role: "bot", botId: "b1", blocks: [file("a1", "cards", 3_800_001)] },
      { id: "m2", role: "bot", botId: "b1", blocks: [image("i1")] },
      { id: "m3", role: "bot", botId: "b1", blocks: [file("a2", "cards", 3_800_002)] },
      { id: "m4", role: "bot", botId: "b1", blocks: [text("Brief.")] },
    ];
    const view = projectAttachments(messages);
    expect(view.visibleMessages.map((message) => message.id)).toEqual(["m4"]);
    // Re-attaching a name is a new version of that file: it shows once, as its latest copy.
    expect(view.attachments.get("m4")).toEqual([image("i1"), file("a2", "cards", 3_800_002)]);
    expect(view.foldedInto.get("m1")).toBe("m4");
  });

  it("never folds into another bot's reply, across the user's turn, or before a reply exists", () => {
    const messages: Message[] = [
      { id: "m1", role: "bot", botId: "b1", blocks: [file("a1", "x")] },
      { id: "m2", role: "bot", botId: "b2", blocks: [text("Hi.")] },
      { id: "m3", role: "bot", botId: "b1", blocks: [file("a2", "y")] },
      { id: "m4", role: "user", blocks: [text("ok")] },
      { id: "m5", role: "bot", botId: "b1", blocks: [file("a3", "z")] },
    ];
    const view = projectAttachments(messages);
    expect(view.visibleMessages).toHaveLength(5);
    expect(view.attachments.size).toBe(0);
  });
});
