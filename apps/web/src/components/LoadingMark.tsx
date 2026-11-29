import { cn } from "@rakazo/ui-web";
import "./LoadingMark.css";

const BARS = 12;
const CYCLE_MS = 1_000;

/**
 * Twelve short bars around a circle, each fading in turn, so a bright head seems to travel round
 * it. Neutral and monochrome; the bars use the muted token and only their opacity moves.
 */
export function LoadingMark({ label, className }: { label: string; className?: string }) {
  return (
    <span role="status" aria-label={label} className={cn("loading-mark size-5", className)}>
      {Array.from({ length: BARS }, (_, index) => (
        <span
          key={index}
          aria-hidden="true"
          className="loading-mark-bar"
          style={{
            transform: `rotate(${index * (360 / BARS)}deg)`,
            animationDelay: `${-(index * CYCLE_MS) / BARS}ms`,
          }}
        />
      ))}
    </span>
  );
}
