/**
 * Pure TypeScript image metadata (EXIF, GPS, XMP, IPTC, comments) stripper.
 * Works directly on JPEG, PNG, and WebP buffers with zero native dependencies
 * so location and camera metadata are removed before sending images to Gemini.
 */

import { detectImageMimeType } from '../shared/pharmacyDetailsHelpers.js';

export interface StripMetadataResult {
  buffer: Buffer;
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  removedSegments: number;
}

/**
 * Strips APP1..APP15 (EXIF/GPS/XMP/IPTC/Adobe) and COM segments from a JPEG.
 * Preserves SOI, APP0 (JFIF header only), quantization/Huffman tables, SOF, SOS,
 * and image scan entropy data verbatim.
 */
function stripJpegMetadata(buf: Buffer): { buffer: Buffer; removedSegments: number } {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error('Invalid JPEG header.');
  }

  const out: Buffer[] = [buf.subarray(0, 2)];
  let pos = 2;
  let removedSegments = 0;

  while (pos + 1 < buf.length) {
    if (buf[pos] !== 0xff) {
      // Unexpected byte before SOS; append remainder intact
      out.push(buf.subarray(pos));
      break;
    }

    // Skip fill bytes (0xFF)
    while (pos < buf.length && buf[pos] === 0xff) pos += 1;
    if (pos >= buf.length) break;

    const marker = buf[pos];
    pos += 1;

    // Start of Scan (0xDA) or End of Image (0xD9): copy everything remaining verbatim
    if (marker === 0xda) {
      out.push(Buffer.from([0xff, marker]));
      out.push(buf.subarray(pos));
      break;
    }
    if (marker === 0xd9) {
      out.push(Buffer.from([0xff, marker]));
      break;
    }

    // Standalone markers without length (RST0..RST7, TEM)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(Buffer.from([0xff, marker]));
      continue;
    }

    if (pos + 1 >= buf.length) break;
    const segLen = buf.readUInt16BE(pos);
    if (segLen < 2 || pos + segLen > buf.length) {
      throw new Error('Malformed JPEG segment.');
    }

    const isApp1To15 = marker >= 0xe1 && marker <= 0xef;
    const isComment = marker === 0xfe;

    if (isApp1To15 || isComment) {
      removedSegments += 1;
    } else {
      out.push(Buffer.from([0xff, marker]));
      out.push(buf.subarray(pos, pos + segLen));
    }

    pos += segLen;
  }

  return { buffer: Buffer.concat(out), removedSegments };
}

const PNG_METADATA_CHUNKS = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);

/**
 * Strips EXIF, text, XMP/iTXt, zTXt, and timestamp chunks from a PNG file.
 */
function stripPngMetadata(buf: Buffer): { buffer: Buffer; removedSegments: number } {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error('Invalid PNG signature.');
  }

  const out: Buffer[] = [buf.subarray(0, 8)];
  let pos = 8;
  let removedSegments = 0;

  while (pos + 8 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
    const chunkTotal = 12 + length; // 4 len + 4 type + data + 4 crc
    if (pos + chunkTotal > buf.length) {
      throw new Error('Malformed PNG chunk.');
    }

    if (PNG_METADATA_CHUNKS.has(type)) {
      removedSegments += 1;
    } else {
      out.push(buf.subarray(pos, pos + chunkTotal));
    }

    pos += chunkTotal;
    if (type === 'IEND') break;
  }

  return { buffer: Buffer.concat(out), removedSegments };
}

const WEBP_METADATA_CHUNKS = new Set(['EXIF', 'XMP ']);

/**
 * Strips EXIF and XMP metadata chunks from a WebP RIFF container and clears
 * the corresponding VP8X header flags so decoders remain strictly valid.
 */
function stripWebpMetadata(buf: Buffer): { buffer: Buffer; removedSegments: number } {
  if (
    buf.length < 12 ||
    buf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buf.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    throw new Error('Invalid WebP header.');
  }

  const chunks: Buffer[] = [];
  let pos = 12;
  let removedSegments = 0;

  while (pos + 8 <= buf.length) {
    const fourCC = buf.subarray(pos, pos + 4).toString('ascii');
    const payloadSize = buf.readUInt32LE(pos + 4);
    const paddedSize = payloadSize + (payloadSize % 2);
    const chunkEnd = pos + 8 + paddedSize;
    if (chunkEnd > buf.length) {
      throw new Error('Malformed WebP chunk.');
    }

    if (WEBP_METADATA_CHUNKS.has(fourCC)) {
      removedSegments += 1;
    } else if (fourCC === 'VP8X' && payloadSize >= 10) {
      const vp8x = Buffer.from(buf.subarray(pos, chunkEnd));
      // Clear XMP (bit 2: 0x04) and EXIF (bit 3: 0x08) flags in byte 8 (first payload byte)
      vp8x[8] = vp8x[8] & ~(0x04 | 0x08);
      chunks.push(vp8x);
    } else {
      chunks.push(buf.subarray(pos, chunkEnd));
    }

    pos = chunkEnd;
  }

  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');

  return { buffer: Buffer.concat([header, body]), removedSegments };
}

/**
 * Verifies real image magic bytes and strips EXIF/GPS/XMP/IPTC metadata.
 */
export function stripImageMetadata(input: Buffer): StripMetadataResult {
  const mime = detectImageMimeType(input);
  if (!mime) {
    throw new Error('Unsupported image format. Please upload a valid JPEG, PNG, or WebP photo.');
  }

  const result =
    mime === 'image/jpeg'
      ? stripJpegMetadata(input)
      : mime === 'image/png'
        ? stripPngMetadata(input)
        : stripWebpMetadata(input);

  // Re-verify magic bytes on the stripped buffer before returning
  if (detectImageMimeType(result.buffer) !== mime) {
    throw new Error('Image verification failed after removing metadata.');
  }

  return {
    buffer: result.buffer,
    mime,
    removedSegments: result.removedSegments,
  };
}
