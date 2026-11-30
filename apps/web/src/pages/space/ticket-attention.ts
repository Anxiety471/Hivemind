import { useLingui } from "@lingui/react/macro";
import type { TicketAttentionCategory } from "@rakazo/contracts";
import { useMemo } from "react";

/** The short line a kept task shows: what the person has to provide. */
export function useAttentionCategoryLabels(): Record<TicketAttentionCategory, string> {
  const { t } = useLingui();
  return useMemo(
    () => ({
      bot_can_do: t`Bots can take it`,
      credential: t`Needs a credential`,
      payment: t`Costs money`,
      irreversible: t`Cannot be undone`,
      preference: t`Your call`,
      physical: t`Needs you in person`,
      unsure: t`Needs a check`,
      returned: t`Bot handed it back`,
    }),
    [t],
  );
}
