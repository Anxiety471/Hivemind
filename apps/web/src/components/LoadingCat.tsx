import { cn } from "@rakazo/ui-web";
import "./LoadingCat.css";

// The scene is drawn on a 44 x 16 pixel grid, one character per pixel:
// "o" crust, "f" frosting, "s" sprinkle, "#" fur, "e" eye (background colour), "c" cheek, "k" star.
// Each sprite is placed at its own offset so the parts can animate separately.
const GRID_W = 44;
const GRID_H = 16;
const CAT_X = 24;
const CAT_Y = 2;

const TART = [
  ".ooooooooooooo.",
  "offfffffffffffo",
  "offsffffffsfffo",
  "offfffsfffffffo",
  "ofsffffffffsffo",
  "offffsffffffffo",
  "offfffffsffsffo",
  "ofsfffffffffffo",
  "offffsfffffsffo",
  "offfffffffffffo",
  ".ooooooooooooo.",
];
// The head overlaps the tart's front edge, low down, like the original. Its left column is a seam in
// the background colour so the two shapes don't merge.
const HEAD = [
  "e#......#",
  "e##....##",
  "e########",
  "e#e####e#",
  "e########",
  "e#c#ee#c#",
  ".e######.",
];
const HEAD_X = 11;
const HEAD_Y = 4;
// Two pairs of stubby legs; the front pair paddles out of step with the back pair.
const LEGS = ["##.......##", "##.......##"];
const TAIL = ["##..", ".###"];
const STAR = [".k.", "kkk", ".k."];

// The trail is cut into segments that bob out of step, so it ripples behind the cat.
const BAND_H = 2;
const SEGMENT_W = 6;
const SEGMENTS = 4;

// Stars drift right to left past the cat at different heights and speeds. `rest` is where each one
// sits when motion is reduced.
const STARS: Array<{
  y: number;
  rest: number;
  delay: number;
  duration: number;
  rows: readonly string[];
}> = [
  { y: 0, rest: 4, delay: 0, duration: 1.6, rows: STAR },
  { y: 13, rest: 15, delay: -0.9, duration: 1.6, rows: STAR },
  { y: 1, rest: 20, delay: -1.2, duration: 2.4, rows: ["k"] },
  { y: 14, rest: 9, delay: -0.3, duration: 2.4, rows: ["k"] },
];

const PIXEL_CLASS: Record<string, string> = {
  o: "loading-cat-crust",
  f: "loading-cat-frosting",
  s: "loading-cat-sprinkle",
  "#": "loading-cat-fur",
  e: "loading-cat-eye",
  c: "loading-cat-cheek",
  k: "loading-cat-star",
};

/** One `<rect>` per horizontal run of the same pixel, so the markup stays small. */
function pixels(rows: readonly string[], x: number, y: number) {
  return rows.flatMap((row, dy) =>
    [...row.matchAll(/([^.])\1*/g)].map((run) => (
      <rect
        key={`${dy}-${run.index}`}
        x={x + run.index}
        y={y + dy}
        width={run[0].length}
        height={1}
        className={PIXEL_CLASS[run[1] ?? ""]}
      />
    )),
  );
}

/**
 * A small pixel cat flying past stars, with a rippling rainbow trail. Decorative parts are hidden
 * from assistive tech; the wrapper carries the accessible status.
 */
export function LoadingCat({
  label,
  size = "page",
  className,
}: {
  label: string;
  /** `page` is 48px tall, `pane` 32px. */
  size?: "page" | "pane";
  className?: string;
}) {
  const scale = size === "page" ? 3 : 2;
  return (
    <span role="status" aria-label={label} className={cn("loading-cat block", className)}>
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox={`0 0 ${GRID_W} ${GRID_H}`}
        width={GRID_W * scale}
        height={GRID_H * scale}
        shapeRendering="crispEdges"
        className="block overflow-hidden"
      >
        {STARS.map((star, index) => (
          <g
            key={`star-${index}`}
            className="loading-cat-drift"
            style={
              {
                animationDelay: `${star.delay}s`,
                animationDuration: `${star.duration}s`,
                "--loading-cat-rest": `${star.rest - GRID_W}px`,
              } as React.CSSProperties
            }
          >
            {pixels(star.rows, GRID_W, star.y)}
          </g>
        ))}
        {Array.from({ length: SEGMENTS }, (_, segment) => (
          <g
            key={`segment-${segment}`}
            className={segment % 2 ? "loading-cat-ripple-b" : "loading-cat-ripple-a"}
          >
            {[0, 1, 2, 3, 4, 5].map((band) => (
              <rect
                key={band}
                x={CAT_X + 2 - (segment + 1) * SEGMENT_W}
                y={CAT_Y + band * BAND_H}
                width={SEGMENT_W}
                height={BAND_H}
                className={`loading-cat-band-${band}`}
              />
            ))}
          </g>
        ))}
        <g className="loading-cat-tail">{pixels(TAIL, CAT_X - 3, CAT_Y + 6)}</g>
        <g className="loading-cat-leg-a">{pixels(LEGS, CAT_X + 1, CAT_Y + 11)}</g>
        <g className="loading-cat-bob">
          {pixels(TART, CAT_X, CAT_Y)}
          {pixels(HEAD, CAT_X + HEAD_X, CAT_Y + HEAD_Y)}
        </g>
        <g className="loading-cat-leg-b">{pixels(LEGS, CAT_X + 3, CAT_Y + 11)}</g>
      </svg>
    </span>
  );
}
