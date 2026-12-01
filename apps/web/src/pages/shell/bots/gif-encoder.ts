/** One RGBA frame (`size * size * 4` bytes) and how long it shows. */
export type GifFrame = { rgba: Uint8ClampedArray; delayMs: number };

const COLORS = 256;
const ALPHA_CUTOFF = 128;

/**
 * A looping GIF89a of square frames sharing one palette. Colors come from the most used
 * 15-bit buckets across every frame; one entry is kept for transparency when a frame has any.
 */
export function encodeGif(frames: readonly GifFrame[], size: number): Uint8Array<ArrayBuffer> {
  const { palette, indexOf, transparent } = buildPalette(frames);
  const out = new ByteWriter();
  out.ascii("GIF89a");
  out.u16(size);
  out.u16(size);
  out.bytes([0xf7, 0, 0]); // Global 256-entry table, 8-bit color resolution.
  out.bytes(palette);
  out.bytes([0x21, 0xff, 0x0b]);
  out.ascii("NETSCAPE2.0");
  out.bytes([0x03, 0x01, 0, 0, 0]); // Loop forever.
  const pixels = new Uint8Array(size * size);
  for (const frame of frames) {
    for (let pixel = 0; pixel < pixels.length; pixel += 1) {
      const offset = pixel * 4;
      pixels[pixel] =
        (frame.rgba[offset + 3] ?? 0) < ALPHA_CUTOFF
          ? transparent
          : (indexOf[bucketKey(frame.rgba, offset)] ?? 0);
    }
    // Graphic control: restore to background after each frame, so transparent pixels stay clear.
    out.bytes([0x21, 0xf9, 0x04, (2 << 2) | (transparent >= 0 ? 1 : 0)]);
    out.u16(Math.round(frame.delayMs / 10));
    out.bytes([Math.max(transparent, 0), 0]);
    out.bytes([0x2c]);
    out.u16(0);
    out.u16(0);
    out.u16(size);
    out.u16(size);
    out.bytes([0]);
    writeLzw(out, pixels);
  }
  out.bytes([0x3b]);
  return out.result();
}

function bucketKey(rgba: Uint8ClampedArray, offset: number): number {
  return (
    (((rgba[offset] ?? 0) >> 3) << 10) |
    (((rgba[offset + 1] ?? 0) >> 3) << 5) |
    ((rgba[offset + 2] ?? 0) >> 3)
  );
}

function buildPalette(frames: readonly GifFrame[]) {
  const counts = new Uint32Array(1 << 15);
  const sums = new Float64Array((1 << 15) * 3);
  let hasTransparent = false;
  for (const { rgba } of frames) {
    for (let offset = 0; offset < rgba.length; offset += 4) {
      if ((rgba[offset + 3] ?? 0) < ALPHA_CUTOFF) {
        hasTransparent = true;
        continue;
      }
      const key = bucketKey(rgba, offset);
      counts[key] = (counts[key] ?? 0) + 1;
      sums[key * 3] = (sums[key * 3] ?? 0) + (rgba[offset] ?? 0);
      sums[key * 3 + 1] = (sums[key * 3 + 1] ?? 0) + (rgba[offset + 1] ?? 0);
      sums[key * 3 + 2] = (sums[key * 3 + 2] ?? 0) + (rgba[offset + 2] ?? 0);
    }
  }
  const used: number[] = [];
  for (let key = 0; key < counts.length; key += 1) if (counts[key]) used.push(key);
  used.sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0));
  const transparent = hasTransparent ? 0 : -1;
  const first = hasTransparent ? 1 : 0;
  const chosen = used.slice(0, COLORS - first);
  const palette = new Uint8Array(COLORS * 3);
  for (const [slot, key] of chosen.entries()) {
    const count = counts[key] ?? 1;
    for (let channel = 0; channel < 3; channel += 1) {
      palette[(slot + first) * 3 + channel] = Math.round((sums[key * 3 + channel] ?? 0) / count);
    }
  }
  const indexOf = new Uint8Array(1 << 15);
  for (const [slot, key] of chosen.entries()) indexOf[key] = slot + first;
  // Buckets left out take the nearest chosen color.
  for (const key of used.slice(chosen.length)) {
    const r = ((key >> 10) & 31) << 3;
    const g = ((key >> 5) & 31) << 3;
    const b = (key & 31) << 3;
    let best = first;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let slot = first; slot < chosen.length + first; slot += 1) {
      const dr = (palette[slot * 3] ?? 0) - r;
      const dg = (palette[slot * 3 + 1] ?? 0) - g;
      const db = (palette[slot * 3 + 2] ?? 0) - b;
      const distance = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = slot;
      }
    }
    indexOf[key] = best;
  }
  return { palette, indexOf, transparent };
}

/** GIF LZW with 8-bit minimum code size, packed into 255-byte sub-blocks. */
function writeLzw(out: ByteWriter, pixels: Uint8Array) {
  const minCodeSize = 8;
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;
  let table = new Map<number, number>();
  const block: number[] = [];
  let bits = 0;
  let bitCount = 0;
  const emit = (code: number) => {
    bits |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      block.push(bits & 0xff);
      bits >>>= 8;
      bitCount -= 8;
    }
  };
  out.bytes([minCodeSize]);
  emit(clearCode);
  let prefix = pixels[0] ?? 0;
  for (let index = 1; index < pixels.length; index += 1) {
    const value = pixels[index] ?? 0;
    const key = (prefix << 8) | value;
    const known = table.get(key);
    if (known !== undefined) {
      prefix = known;
      continue;
    }
    emit(prefix);
    if (nextCode === 4096) {
      emit(clearCode);
      nextCode = endCode + 1;
      codeSize = minCodeSize + 1;
      table = new Map();
    } else {
      if (nextCode >= 1 << codeSize) codeSize += 1;
      table.set(key, nextCode);
      nextCode += 1;
    }
    prefix = value;
  }
  emit(prefix);
  emit(endCode);
  if (bitCount > 0) block.push(bits & 0xff);
  for (let start = 0; start < block.length; start += 255) {
    const chunk = block.slice(start, start + 255);
    out.bytes([chunk.length]);
    out.bytes(chunk);
  }
  out.bytes([0]);
}

class ByteWriter {
  #chunks: number[] = [];
  bytes(values: ArrayLike<number>) {
    for (let index = 0; index < values.length; index += 1) this.#chunks.push(values[index] ?? 0);
  }
  ascii(text: string) {
    for (const char of text) this.#chunks.push(char.charCodeAt(0));
  }
  u16(value: number) {
    this.#chunks.push(value & 0xff, (value >> 8) & 0xff);
  }
  result(): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(this.#chunks);
  }
}
