import { inflateRawSync } from 'zlib';

/** Reads the files back out of the zip, following its index as Excel does. */
export function unzip(b: Buffer): Record<string, string> {
  const end = b.lastIndexOf('PK\x05\x06', undefined, 'latin1'), out: Record<string, string> = {};
  let at = b.readUInt32LE(end + 16);
  for (let n = b.readUInt16LE(end + 10); n > 0; n--) {
    const size = b.readUInt32LE(at + 20), nameLength = b.readUInt16LE(at + 28), local = b.readUInt32LE(at + 42), from = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    out[b.toString('utf8', at + 46, at + 46 + nameLength)] = inflateRawSync(b.subarray(from, from + size)).toString('utf8');
    at += 46 + nameLength + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return out;
}
