export type Dimensions = { width: number; height: number };

function matches(a: Dimensions, b: Dimensions) {
  return a.width === b.width && a.height === b.height;
}

// Parse container boundaries before reading any codec-specific offsets. This is a
// header check, not an entropy decoder. Agents must decode both files locally.
export function staticWebP(buffer: ArrayBuffer): Dimensions | null {
  const data = new DataView(buffer);
  const length = data.byteLength;
  const u32 = (pos: number) => data.getUint32(pos, true);
  const u24 = (pos: number) => data.getUint16(pos, true) + data.getUint8(pos + 2) * 65536;
  const tag = (pos: number) => String.fromCharCode(...new Uint8Array(buffer, pos, 4));
  if (length < 20 || tag(0) !== "RIFF" || tag(8) !== "WEBP" || u32(4) !== length - 8) return null;

  let canvas: Dimensions | undefined;
  let picture: Dimensions | undefined;
  let alpha = false;
  let flags = 0;
  let chunks = 0;
  for (let offset = 12; offset < length;) {
    if (offset + 8 > length || ++chunks > 1024) return null;
    const kind = tag(offset);
    const size = u32(offset + 4);
    const start = offset + 8;
    offset = start + size + (size & 1);
    if (offset > length || (size & 1 && data.getUint8(offset - 1) !== 0)) return null;
    switch (kind) {
      case "ANIM":
      case "ANMF":
        return null;
      case "VP8X":
        if (start !== 20 || size !== 10) return null;
        flags = u32(start);
        if (flags & ~0x3c) return null; // no reserved bits or animation
        canvas = { width: u24(start + 4) + 1, height: u24(start + 7) + 1 };
        break;
      case "ALPH":
        if (!(flags & 0x10) || picture || alpha || size < 2) return null;
        alpha = true;
        break;
      case "VP8 ": {
        if (picture || size <= 10 || u24(start + 3) !== 0x2a019d) return null;
        const header = u24(start);
        if ((header & 1) || !(header & 16) || (header >>> 5) > size - 10) return null;
        picture = {
          width: data.getUint16(start + 6, true) & 0x3fff,
          height: data.getUint16(start + 8, true) & 0x3fff,
        };
        if (!picture.width || !picture.height || Boolean(flags & 0x10) !== alpha) return null;
        break;
      }
      case "VP8L": {
        if (picture || alpha || size <= 5 || data.getUint8(start) !== 0x2f) return null;
        const packed = u32(start + 1);
        if (packed >>> 29) return null;
        picture = { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
        break;
      }
    }
  }
  if (!picture || (canvas && !matches(picture, canvas))) return null;
  return picture;
}

export function gallerySizesFit(display: Dimensions, preview: Dimensions) {
  if (display.width > 1600 || display.height > 16383) return false;
  if (preview.width > Math.min(display.width, 512) || preview.height > Math.min(display.height, 640)) return false;
  // Allow rounding of the shorter edge, including a one-pixel minimum.
  const wide = display.width >= display.height;
  const long = wide ? display.width : display.height;
  const scaled = wide ? preview.width * display.height : preview.height * display.width;
  const short = wide ? preview.height : preview.width;
  return Math.abs(short - Math.max(1, scaled / long)) < 1;
}
