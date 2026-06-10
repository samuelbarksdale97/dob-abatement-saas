/**
 * Image dimension reading that works in BOTH browser and Node — the
 * submission PDF is generated client-side in the web app and server-side for
 * the Slack surface. Header bytes are parsed directly (PNG/JPEG); the
 * browser Image element is only a fallback for exotic formats.
 */

export function getImageDimensions(dataUrl: string): Promise<{ width: number; height: number }> {
  const parsed = parseImageDimensions(dataUrlBytes(dataUrl));
  if (parsed) return Promise.resolve(parsed);

  if (typeof Image !== 'undefined') {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => reject(new Error('Failed to read image dimensions'));
      img.src = dataUrl;
    });
  }
  return Promise.reject(new Error('Unsupported image format for dimension parsing'));
}

function dataUrlBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** Reads PNG / JPEG dimensions straight from the header bytes. */
export function parseImageDimensions(b: Uint8Array): { width: number; height: number } | null {
  // PNG: IHDR width/height at fixed offsets
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  // JPEG: scan for a Start-Of-Frame marker
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i < b.length - 9) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = (b[i + 2] << 8) | b[i + 3];
      const isSOF = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSOF) {
        return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
      }
      i += 2 + len;
    }
  }
  return null;
}
