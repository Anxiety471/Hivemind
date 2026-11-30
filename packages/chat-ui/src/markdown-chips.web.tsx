import { cssVariableName, pageIconBars } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import type { ChatMarkdownProps } from "./markdown";
import { ReferenceHoverCard } from "./markdown-reference-card.web";
import { PAGE_ICON } from "./page-icon";
import type { ChatReferenceContext } from "./references";
import { describeChatReference, TICKET_URL_PREFIX } from "./references";

export function PageChip({
  pageId,
  openPage,
  children,
}: {
  pageId: string;
  openPage: ((pageId: string) => void) | undefined;
  children: ReactNode;
}) {
  return openPage ? (
    <button type="button" className="rk-chat-page-chip" onClick={() => openPage(pageId)}>
      <PageIcon className="rk-chat-page-chip-icon" />
      <span className="rk-chat-page-chip-title">{children}</span>
    </button>
  ) : (
    <span>{children}</span>
  );
}

/** A file attached to the message, named in its text: a link-like button that shows the file. */
export function AttachmentChip({
  attachmentId,
  openAttachment,
  children,
}: {
  attachmentId: string;
  openAttachment: ((attachmentId: string) => void) | undefined;
  children: ReactNode;
}) {
  return openAttachment ? (
    <button
      type="button"
      className="rk-chat-page-chip"
      onClick={() => openAttachment(attachmentId)}
    >
      <span className="rk-chat-page-chip-title">{children}</span>
    </button>
  ) : (
    <span>{children}</span>
  );
}

/** A ticket named in a message: its ref as a calm link-like button that opens the ticket. */
export function TicketChip({
  ticketRef,
  openTicket,
  decideTicket,
  referenceContext,
  children,
}: {
  ticketRef: string;
  openTicket: ((ticketRef: string) => void) | undefined;
  decideTicket: ChatMarkdownProps["onDecideTicket"];
  referenceContext: ChatReferenceContext | undefined;
  children: ReactNode;
}) {
  const preview = describeChatReference(`${TICKET_URL_PREFIX}${ticketRef}`, referenceContext);
  // A dot marks a ticket whose board decision still waits for an answer.
  const pending =
    preview?.kind === "ticket" && Boolean(preview.decision && !preview.decision.answer);
  const chip = openTicket ? (
    <button
      type="button"
      className={
        pending ? "rk-chat-ticket-chip rk-chat-ticket-chip-pending" : "rk-chat-ticket-chip"
      }
      onClick={() => openTicket(ticketRef)}
    >
      {children}
    </button>
  ) : (
    <span className={pending ? "rk-chat-ticket-chip-pending" : undefined}>{children}</span>
  );
  return (
    <ReferenceHoverCard preview={preview} onDecideTicket={decideTicket}>
      {chip}
    </ReferenceHoverCard>
  );
}

/** The page icon (see `PAGE_ICON`), sized by its container. */
export function PageIcon({ className }: { className?: string }) {
  const { width: w, height: h, radius: r, foldX, foldY } = PAGE_ICON;
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${w} ${h}`} className={className}>
      <path
        d={`M${r} 0.25H${foldX}L${w - 0.25} ${foldY}V${h - r}A${r - 0.25} ${r - 0.25} 0 0 1 ${w - r} ${h - 0.25}H${r}A${r - 0.25} ${r - 0.25} 0 0 1 0.25 ${h - r}V${r}A${r - 0.25} ${r - 0.25} 0 0 1 ${r} 0.25Z`}
        fill="var(--page-icon-sheet)"
        stroke="var(--page-icon-edge)"
        strokeWidth="0.5"
      />
      <path
        d={`M${foldX} 0.25L${w - 0.25} ${foldY}H${foldX + 2}A2 2 0 0 1 ${foldX} ${foldY - 2}Z`}
        fill="var(--page-icon-fold)"
      />
      {PAGE_ICON.lines.map((line) => (
        <rect
          key={line.y}
          x={line.x}
          y={line.y}
          width={line.width}
          height={line.height}
          rx={line.height / 2}
          fill={`var(${cssVariableName(line.token)})`}
        />
      ))}
      {PAGE_ICON.bars.map((bar, index) => (
        <rect
          key={bar.x}
          x={bar.x}
          y={bar.y}
          width={PAGE_ICON.barWidth}
          height={bar.height}
          rx={PAGE_ICON.barWidth / 2}
          fill={pageIconBars[index]}
        />
      ))}
    </svg>
  );
}
