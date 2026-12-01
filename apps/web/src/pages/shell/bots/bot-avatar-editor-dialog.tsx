import { t } from "@lingui/core/macro";
import type { Bot } from "@rakazo/contracts";
import { useRef, useState } from "react";
import { useSave } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { AvatarStudioDialog } from "./avatar-studio-dialog";

/** Avatar Studio opened from a chat's menu; the look is saved when the studio closes. */
export function BotAvatarEditorDialog({
  bot,
  onClose,
  onSaved,
}: {
  bot: Pick<Bot, "id" | "color" | "avatarSet" | "status">;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [look, setLook] = useState({ color: bot.color, avatarSet: bot.avatarSet });
  // An upload picks and closes in one go, before React shows the pick.
  const latest = useRef(look);
  const save = useSave({
    save: (input: typeof look, client) =>
      client.bots.update({
        botId: bot.id,
        color: input.color,
        ...(input.avatarSet !== bot.avatarSet ? { avatarSet: input.avatarSet } : {}),
      }),
    onSaved: async () => {
      await onSaved();
      onClose();
    },
    closesScreen: true,
  });
  return (
    <AvatarStudioDialog
      open
      value={look.color}
      identity={bot.id}
      status={bot.status}
      avatarSet={look.avatarSet}
      saving={save.pending}
      error={save.error ? errorText(save.error, t`Could not save the avatar`) : null}
      onChange={(color, avatarSet) => {
        latest.current = { color, avatarSet: avatarSet ?? latest.current.avatarSet };
        setLook(latest.current);
      }}
      onOpenChange={(open) => {
        if (open || save.pending) return;
        const next = latest.current;
        if (next.color === bot.color && next.avatarSet === bot.avatarSet) onClose();
        else save.run(next);
      }}
    />
  );
}
