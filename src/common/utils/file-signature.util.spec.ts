import { detectUploadMime } from './file-signature.util';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const chunk = (type: string, size = 0) => {
  const b = Buffer.alloc(12 + size);
  b.writeUInt32BE(size, 0);
  b.write(type, 4, 'latin1');
  return b;
};
const png = (...chunks: Buffer[]) => Buffer.concat([Buffer.from(PNG), ...chunks]);

describe('detectUploadMime', () => {
  it.each([
    ['JPEG', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), 'image/jpeg'],
    ['PNG', png(chunk('IHDR', 13), chunk('IDAT', 4), chunk('IEND')), 'image/png'],
    ['WebP', Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1'), 'image/webp'],
    ['PDF', Buffer.from('%PDF-1.7\n%%EOF'), 'application/pdf'],
    ['PDF saved with a byte-order mark', Buffer.from('\ufeff%PDF-1.7'), 'application/pdf'],
  ])('recognises a %s', (_name, bytes, mime) => expect(detectUploadMime(bytes)).toBe(mime));

  it.each([
    ['an empty file', Buffer.alloc(0)],
    ['a cut-off signature', Buffer.from([0xff, 0xd8])],
    ['a PNG cut off after its signature', png()],
    ['plain text', Buffer.from('hello')],
    ['HTML', Buffer.from('<html><script>alert(1)</script>')],
    ['a Windows program', Buffer.from('MZ\x90\x00', 'latin1')],
    ['a ZIP', Buffer.from('PK\x03\x04', 'latin1')],
    ['a WAV, which also starts with RIFF', Buffer.from('RIFF\x10\x00\x00\x00WAVEfmt ', 'latin1')],
    ['an animated PNG', png(chunk('IHDR', 13), chunk('acTL', 8), chunk('IDAT', 4))],
    ['an Illustrator file', Buffer.from('%PDF-1.5\n' + ' '.repeat(2000) + 'AIPrivateData1')],
    ['a PDF signature that is not at the start', Buffer.from('x%PDF-1.7')],
  ])('refuses %s', (_name, bytes) => expect(detectUploadMime(bytes)).toBeUndefined());

  it('finishes quickly on a 10 MB PNG made only of empty chunks', () => {
    const start = Date.now();
    detectUploadMime(png(Buffer.alloc(10 * 1024 * 1024)));
    expect(Date.now() - start).toBeLessThan(3000);
  });
});
