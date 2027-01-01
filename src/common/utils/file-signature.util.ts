// Works out what an uploaded file really is from its own bytes, never from its name.
// Knows only the types AgriConnect accepts. A general-purpose detector parses dozens of
// formats nobody may upload, and one of those parsers could be made to loop forever.
export type UploadMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

const JPEG = Buffer.from([0xff, 0xd8, 0xff]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

const starts = (b: Buffer, sig: Buffer, at = 0) => b.subarray(at, at + sig.length).equals(sig);
const text = (b: Buffer, from: number, to: number) => b.toString('latin1', from, to);

/** Animated PNGs are not accepted: their "acTL" chunk comes before the first image data. */
function isStillPng(b: Buffer): boolean {
  if (b.length < 16) return false; // cut off before its first chunk
  // Every step moves at least 12 bytes forward, so this always ends.
  for (let at = PNG.length; at + 8 <= b.length; at += 12 + b.readUInt32BE(at)) {
    const type = text(b, at + 4, at + 8);
    if (type === 'IDAT') return true;
    if (type === 'acTL') return false;
  }
  return true;
}

export function detectUploadMime(b: Buffer): UploadMime | undefined {
  if (starts(b, JPEG)) return 'image/jpeg';
  if (starts(b, PNG)) return isStillPng(b) ? 'image/png' : undefined;
  if (text(b, 0, 4) === 'RIFF' && text(b, 8, 12) === 'WEBP') return 'image/webp';
  const pdfAt = starts(b, UTF8_BOM) ? UTF8_BOM.length : 0;
  // Adobe Illustrator files also start like a PDF, but are not accepted.
  if (text(b, pdfAt, pdfAt + 4) === '%PDF') return b.includes('AIPrivateData') ? undefined : 'application/pdf';
  return undefined;
}
