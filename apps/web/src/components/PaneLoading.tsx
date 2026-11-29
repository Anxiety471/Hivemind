import { useLingui } from "@lingui/react/macro";
import { cn } from "@rakazo/ui-web";
import { SlowHint } from "./ai/primitives";
import { LoadingCat } from "./LoadingCat";

/**
 * A wait inside a pane, never a blank one: the cat fades in after a moment, and a wait that
 * lasts says so calmly a little later. It fills whatever height its pane gives it.
 */
export function PaneLoading({ className }: { className?: string }) {
  const { t } = useLingui();
  return (
    <div className={cn("grid flex-1 place-items-center", className)}>
      <span className="flex flex-col items-center gap-3">
        <span className="animate-in fade-in-0 slide-in-from-bottom-1 fill-mode-both delay-300 duration-200 motion-reduce:animate-none">
          <LoadingCat label={t`Loading…`} size="pane" />
        </span>
        <SlowHint pending />
      </span>
    </div>
  );
}
