import { artifactPreviewKind } from "@rakazo/contracts";
import { ArtifactFileCard } from "../../../components/messages/ArtifactFileCard";
import type { AttachmentBlock } from "../../../lib/chat/attachment-fold";
import { ArtifactImage } from "./message-cards";

type FileBlock = Extract<AttachmentBlock, { kind: "file" }>;

/** A reply's attachments: images, then videos, then other files, each row wrapping to the column. */
export function MessageAttachments({ attachments }: { attachments: readonly AttachmentBlock[] }) {
  const images = attachments.filter((block) => block.kind === "image");
  const files = attachments.filter((block): block is FileBlock => block.kind === "file");
  const videos = files.filter((block) => artifactPreviewKind(block.mimeType) === "video");
  const others = files.filter((block) => artifactPreviewKind(block.mimeType) !== "video");
  return (
    <div data-testid="message-attachments" className="mt-3 flex flex-col gap-2">
      {images.length > 0 ? (
        <div className="flex flex-wrap items-start gap-2">
          {images.map((block) => (
            <div key={block.artifactId} data-attachment-id={block.artifactId}>
              <ArtifactImage artifactId={block.artifactId} name={block.name} />
            </div>
          ))}
        </div>
      ) : null}
      {[videos, others].map((row) =>
        row.length > 0 ? (
          <div
            key={row === videos ? "videos" : "files"}
            className="flex flex-wrap items-start gap-2"
          >
            {row.map((block) => (
              <div key={block.artifactId} data-attachment-id={block.artifactId}>
                <ArtifactFileCard
                  artifactId={block.artifactId}
                  name={block.name}
                  mimeType={block.mimeType}
                  size={block.size}
                />
              </div>
            ))}
          </div>
        ) : null,
      )}
    </div>
  );
}

/** Brings an attachment a reply links to (`attachment:<artifactId>`) into view and focuses it. */
export function showAttachment(artifactId: string) {
  const target = [
    ...document.querySelectorAll<HTMLElement>(`[data-attachment-id="${CSS.escape(artifactId)}"]`),
  ].at(-1);
  if (!target) return;
  target.scrollIntoView({ behavior: "smooth", block: "nearest" });
  target.querySelector<HTMLElement>("button, video")?.focus({ preventScroll: true });
}
