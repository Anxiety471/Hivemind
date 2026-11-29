import { useLingui } from "@lingui/react/macro";
import { SlowHint } from "./ai/primitives";
import { LoadingCat } from "./LoadingCat";

/**
 * A whole-page wait. The cat fades in late, so a quick load paints nothing in between, and a
 * load that lasts says so calmly a little later.
 */
export function PageLoading(props: React.ComponentPropsWithoutRef<"div">) {
  const { t } = useLingui();
  return (
    <div className="grid h-full place-items-center bg-background" {...props}>
      <span className="flex flex-col items-center gap-3">
        <span className="animate-in fade-in-0 slide-in-from-bottom-1 fill-mode-both delay-500 duration-200 motion-reduce:animate-none">
          <LoadingCat label={t`Loading…`} size="page" />
        </span>
        <SlowHint pending />
      </span>
    </div>
  );
}
