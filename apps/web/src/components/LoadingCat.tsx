import { cn } from "@rakazo/ui-web";
import "./LoadingCat.css";

// The cat is drawn on a 30 x 16 pixel grid, one character per pixel:
// "#" fur, "s" spot, "e" eye or nose (background colour), "k" star. Each sprite is placed on the grid
// at its offset, so the body, legs, tail and trail can animate as separate parts.
const GRID_W = 30;
const GRID_H = 16;
const CAT_X = 12;
const CAT_Y = 2;
const CAT_W = 18;

/** One row of the cat's sprite with pixels at the given columns. */
const row = (cols: readonly number[]) =>
  Array.from({ length: CAT_W }, (_, col) => (cols.includes(col) ? "#" : ".")).join("");

const BODY = [
  // ears, head (eyes, nose), then the pop-tart body with its sprinkles
  "...........#....#.",
  "...........##..##.",
  "...........######.",
  "...........#e##e#.",
  "...........#####e.",
  ".###########......",
  ".##s##s#####......",
  ".#s#####s###......",
  ".###s#######......",
  "..##########......",
];
const LEG_A = [row([3, 8]), row([3, 8])];
const LEG_B = [row([5, 10]), row([5, 10])];
const TAIL = [row([0]), row([0])];
const STAR_PLUS = [".k.", "kkk", ".k."];
const STAR_DOT = ["k"];

// Each band of the rainbow trail starts at its own column, so the left end is stepped like pixel art.
const TRAIL_START = [3, 1, 0, 0, 1, 3];
const TRAIL_END = CAT_X + 2;

const STARS: Array<{ x: number; y: number; rows: readonly string[] }> = [
  { x: 3, y: 1, rows: STAR_PLUS },
  { x: 9, y: 3, rows: STAR_PLUS },
  { x: 5, y: 14, rows: STAR_DOT },
  { x: 20, y: 0, rows: STAR_DOT },
];

const PIXEL_CLASS: Record<string, string> = {
  "#": "loading-cat-fur",
  s: "loading-cat-spot",
  e: "loading-cat-eye",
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
 * A small pixel cat flying in place, with a rainbow trail and twinkling stars. Decorative parts are
 * hidden from assistive tech; the wrapper carries the accessible status.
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
        className="block"
      >
        {TRAIL_START.map((start, band) => (
          <rect
            key={`band-${band}`}
            x={start}
            y={CAT_Y + 4 + band}
            width={TRAIL_END - start}
            height={1}
            className={`loading-cat-band loading-cat-band-${band}`}
            style={{ animationDelay: `${-band * 0.08}s` }}
          />
        ))}
        {STARS.map((star, index) => (
          <g
            key={`star-${index}`}
            className="loading-cat-twinkle"
            style={{ animationDelay: `${-index * 0.25}s` }}
          >
            {pixels(star.rows, star.x, star.y)}
          </g>
        ))}
        <g className="loading-cat-tail">{pixels(TAIL, CAT_X, CAT_Y + 4)}</g>
        <g className="loading-cat-body">{pixels(BODY, CAT_X, CAT_Y)}</g>
        <g className="loading-cat-leg-a">{pixels(LEG_A, CAT_X, CAT_Y + 10)}</g>
        <g className="loading-cat-leg-b">{pixels(LEG_B, CAT_X, CAT_Y + 10)}</g>
      </svg>
    </span>
  );
}
