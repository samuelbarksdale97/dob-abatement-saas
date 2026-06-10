/**
 * Server-side image normalization. Two hard-won constraints shape this:
 * 1. @napi-rs/canvas SEGFAULTS (kills the process, no throw) when fed HEIC —
 *    formats must be sniffed from magic bytes BEFORE any native decode.
 * 2. iPhone uploads are HEIC by default, so "just reject them" isn't an
 *    option for contractor photos — they're converted to JPEG instead.
 */

export type SniffedFormat = 'png' | 'jpeg' | 'webp' | 'gif' | 'heic' | 'unknown';

export function sniffImageFormat(buf: Buffer): SniffedFormat {
  if (buf.length < 12) return 'unknown';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpeg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'gif';
  // ISO-BMFF: size + 'ftyp' + brand (heic/heix/hevc/mif1/msf1 = HEIF family)
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'heif'].includes(brand)) return 'heic';
  }
  return 'unknown';
}

const CANVAS_SAFE: SniffedFormat[] = ['png', 'jpeg', 'webp', 'gif'];

/**
 * Normalize any supported upload to a JPEG buffer. HEIC goes through the
 * pure-JS heic-convert (no native crash risk); canvas-safe formats are
 * re-encoded via @napi-rs/canvas; anything else is rejected with a throw —
 * never a segfault.
 */
export async function normalizeToJpeg(buffer: Buffer): Promise<Buffer> {
  const format = sniffImageFormat(buffer);

  if (format === 'heic') {
    const { default: convert } = await import('heic-convert');
    const out = await convert({ buffer, format: 'JPEG', quality: 0.85 });
    return Buffer.from(out);
  }

  if (!CANVAS_SAFE.includes(format)) {
    throw new Error(`Unsupported image format (${format}) — refusing native decode`);
  }
  if (format === 'jpeg') return buffer; // already what we need

  const { loadImage, createCanvas } = await import('@napi-rs/canvas');
  const img = await loadImage(buffer);
  const canvas = createCanvas(img.width, img.height);
  canvas.getContext('2d').drawImage(img, 0, 0);
  return canvas.toBuffer('image/jpeg', 85);
}

export async function normalizeToJpegDataUrl(buffer: Buffer): Promise<string> {
  const jpeg = await normalizeToJpeg(buffer);
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
}
