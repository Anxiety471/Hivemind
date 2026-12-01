import { t } from "@lingui/core/macro";
import { BotAvatar } from "@rakazo/ui-web";
import { Pencil } from "lucide-react";
import { Suspense, useState } from "react";
import { lazyComponent } from "../../../lib/platform/preload-recovery";
import type { AvatarStudioProps } from "./avatar-studio-dialog";

// The studio loads on first open, keeping it out of the startup bundle.
const AvatarStudioDialog = lazyComponent(() =>
  import("./avatar-studio-dialog").then((module) => module.AvatarStudioDialog),
);

/** A bot's avatar that opens Avatar Studio. */
export function AvatarStudioPopover({
  size = 72,
  disabled = false,
  ...studio
}: AvatarStudioProps & { size?: number; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="group relative cursor-pointer rounded-2xl outline-none transition-transform hover:scale-[1.03] focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={t`Customize bot avatar`}
        data-testid="avatar-studio-trigger"
      >
        <BotAvatar
          color={studio.value}
          identity={studio.identity}
          size={size}
          status={studio.status}
          avatarSet={studio.avatarSet}
        />
        <div className="absolute -right-0.5 -bottom-0.5 flex size-5 items-center justify-center rounded-full border-2 border-background bg-secondary text-foreground shadow-md opacity-0 transition group-hover:scale-110 group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
          <Pencil size={10} strokeWidth={2.2} />
        </div>
      </button>
      {open ? (
        <Suspense fallback={null}>
          <AvatarStudioDialog {...studio} open onOpenChange={setOpen} />
        </Suspense>
      ) : null}
    </>
  );
}
