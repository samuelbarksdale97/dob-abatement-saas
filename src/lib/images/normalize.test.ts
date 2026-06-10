import { describe, it, expect } from 'vitest';
import { sniffImageFormat } from './normalize';

function bytes(...parts: Array<number[] | string>): Buffer {
  return Buffer.concat(
    parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'ascii') : Buffer.from(p))),
  );
}

describe('sniffImageFormat', () => {
  it('identifies PNG', () => {
    expect(sniffImageFormat(bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a], [0, 0, 0, 0]))).toBe('png');
  });

  it('identifies JPEG', () => {
    expect(sniffImageFormat(bytes([0xff, 0xd8, 0xff, 0xe0], 'JFIF', [0, 0, 0, 0]))).toBe('jpeg');
  });

  it('identifies WebP', () => {
    expect(sniffImageFormat(bytes('RIFF', [0, 0, 0, 0], 'WEBP'))).toBe('webp');
  });

  it('identifies iPhone HEIC (the format that segfaults native canvas)', () => {
    expect(sniffImageFormat(bytes([0x00, 0x00, 0x00, 0x24], 'ftypheic', [0, 0, 0, 0]))).toBe('heic');
    expect(sniffImageFormat(bytes([0x00, 0x00, 0x00, 0x18], 'ftypmif1', [0, 0, 0, 0]))).toBe('heic');
  });

  it('returns unknown for anything else — never reaches native decode', () => {
    expect(sniffImageFormat(bytes('GARBAGE DATA'))).toBe('unknown');
    expect(sniffImageFormat(Buffer.alloc(4))).toBe('unknown');
    expect(sniffImageFormat(bytes([0x00, 0x00, 0x00, 0x20], 'ftypavif', [0, 0, 0, 0]))).toBe('unknown');
  });
});
