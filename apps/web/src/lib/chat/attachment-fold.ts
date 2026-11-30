import type { MessageBlock } from "@rakazo/contracts";

export type AttachmentBlock = Extract<MessageBlock, { kind: "image" | "file" }>;

const isAttachment = (block: MessageBlock): block is AttachmentBlock =>
  block.kind === "image" || block.kind === "file";

/**
 * Attachment-only bot messages (each `attach_file` posts one) fold under the same bot's next
 * reply, which introduces them, so files sit below the text that talks about them.
 */
export function projectAttachments<
  Message extends { id: string; role: string; botId?: string; blocks: MessageBlock[] },
>(messages: readonly Message[]) {
  const attachments = new Map<string, AttachmentBlock[]>();
  const foldedInto = new Map<string, string>();
  messages.forEach((message, index) => {
    if (
      message.role !== "bot" ||
      message.blocks.length === 0 ||
      !message.blocks.every(isAttachment)
    )
      return;
    for (const next of messages.slice(index + 1)) {
      if (next.role !== "bot" || next.botId !== message.botId) return;
      if (!next.blocks.some((block) => block.kind === "text")) continue;
      attachments.set(next.id, [...(attachments.get(next.id) ?? []), ...message.blocks]);
      foldedInto.set(message.id, next.id);
      return;
    }
  });
  for (const [id, blocks] of attachments) {
    const latest = new Map<string, AttachmentBlock>();
    for (const block of blocks) {
      // One file sent twice (same name and size) shows once, as its latest copy.
      const key =
        block.kind === "file" ? `file:${block.name}:${block.size}` : `image:${block.artifactId}`;
      latest.delete(key);
      latest.set(key, block);
    }
    attachments.set(id, [...latest.values()]);
  }
  return {
    visibleMessages: messages.filter((message) => !foldedInto.has(message.id)),
    attachments,
    foldedInto,
  };
}
