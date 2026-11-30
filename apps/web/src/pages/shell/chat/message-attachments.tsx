import { ArtifactFileCard } from "../../../components/messages/ArtifactFileCard";
import type { AttachmentBlock } from "../../../lib/chat/attachment-fold";
import { ArtifactImage } from "./message-cards";

/** A reply's attachments: images side by side, then files, wrapping to the column. */
export function MessageAttachments({ attachments }: { attachments: readonly AttachmentBlock[] }) {
  const images = attachments.filter((block) => block.kind === "image");
  const files = attachments.filter((block) => block.kind === "file");
  return (
    <div data-testid="message-attachments" className="mt-3 flex flex-col gap-2">
      {images.length > 0 ? (
        <div className="flex flex-wrap items-start gap-2">
          {images.map((block) => (
            <ArtifactImage key={block.artifactId} artifactId={block.artifactId} name={block.name} />
          ))}
        </div>
      ) : null}
      {files.length > 0 ? (
        <div className="flex flex-wrap items-start gap-2">
          {files.map((block) => (
            <ArtifactFileCard
              key={block.artifactId}
              artifactId={block.artifactId}
              name={block.name}
              mimeType={block.mimeType}
              size={block.size}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
