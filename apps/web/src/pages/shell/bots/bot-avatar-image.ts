import { BOT_AVATAR_VALUE_MAX_LENGTH } from "@rakazo/contracts";
import { encodeGif } from "./gif-encoder";

const STILL_SIZE = 256;
/** Animated avatars shrink until they fit the stored-value cap. */
const ANIMATED_SIZES = [128, 96, 72, 56] as const;
const MAX_FRAMES = 120;
/** Browsers clamp shorter GIF delays to 100 ms; keep what they would show. */
const MIN_FRAME_MS = 20;

/**
 * A bot avatar value (`data:image/...`) for a picked image, or null when it can't fit.
 * Stills become a 256px webp; GIFs stay animated, re-encoded small enough to store.
 */
export async function encodeBotAvatarFile(file: Blob): Promise<string | null> {
  if (!file.type.startsWith("image/")) return null;
  if (file.type === "image/gif") return encodeAnimatedGif(file);
  return encodeStill(file);
}

async function encodeStill(file: Blob): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = STILL_SIZE;
    canvas.height = STILL_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    drawCover(ctx, bitmap, bitmap.width, bitmap.height, STILL_SIZE);
    return fits(canvas.toDataURL("image/webp", 0.9));
  } finally {
    bitmap.close();
  }
}

async function encodeAnimatedGif(file: Blob): Promise<string | null> {
  const frames = typeof ImageDecoder === "undefined" ? null : await decodeFrames(file);
  // A browser that can't read frames keeps the file as it is when it already fits.
  if (!frames) return fits(await readDataUrl(file));
  try {
    if (frames.length <= 1) return encodeStill(file);
    for (const size of ANIMATED_SIZES) {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      const gifFrames = frames.map((frame) => {
        ctx.clearRect(0, 0, size, size);
        drawCover(ctx, frame.image, frame.image.displayWidth, frame.image.displayHeight, size);
        return { rgba: ctx.getImageData(0, 0, size, size).data, delayMs: frame.delayMs };
      });
      const gif = encodeGif(gifFrames, size);
      const value = fits(await readDataUrl(new Blob([gif], { type: "image/gif" })));
      if (value) return value;
    }
    return null;
  } finally {
    for (const frame of frames) frame.image.close();
  }
}

type DecodedFrame = { image: VideoFrame; delayMs: number };

/** Composited frames, evenly thinned to `MAX_FRAMES` with their time merged in. */
async function decodeFrames(file: Blob): Promise<DecodedFrame[] | null> {
  const decoder = new ImageDecoder({ data: await file.arrayBuffer(), type: file.type });
  const frames: DecodedFrame[] = [];
  try {
    await decoder.tracks.ready;
    await decoder.completed;
    const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
    if (count === 0) return null;
    const step = Math.ceil(count / MAX_FRAMES);
    for (let index = 0; index < count; index += 1) {
      const { image } = await decoder.decode({ frameIndex: index });
      const delayMs = Math.max(MIN_FRAME_MS, Math.round((image.duration ?? 0) / 1000) || 100);
      const kept = frames.at(-1);
      if (index % step === 0 || !kept) frames.push({ image, delayMs });
      else {
        kept.delayMs += delayMs;
        image.close();
      }
    }
    return frames;
  } catch {
    for (const frame of frames) frame.image.close();
    return null;
  } finally {
    decoder.close();
  }
}

/** Center-crops the source to a square filling the canvas. */
function drawCover(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  width: number,
  height: number,
  size: number,
) {
  const side = Math.min(width, height);
  ctx.drawImage(source, (width - side) / 2, (height - side) / 2, side, side, 0, 0, size, size);
}

function fits(value: string): string | null {
  return value.length <= BOT_AVATAR_VALUE_MAX_LENGTH ? value : null;
}

function readDataUrl(blob: Blob): Promise<string> {
  // The web lib target predates Promise.withResolvers.
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
