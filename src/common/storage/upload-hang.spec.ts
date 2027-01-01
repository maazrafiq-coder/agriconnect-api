import { spawnSync } from 'child_process';
import { join } from 'path';

// A 4 KB file with an ASF (Windows Media) header and zero-size sub-headers made the old
// `file-type` check loop forever, which froze the whole server (GHSA-5v7r-6r5c-r473).
// That loop also blocks Jest's own timeout, so the real upload code runs in a separate
// process that can be stopped.
const UPLOAD = `
  const { s3MulterStorage } = require(process.env.STORAGE_FILE);
  const { PassThrough } = require('stream');
  const bytes = Buffer.alloc(4096);
  Buffer.from([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9]).copy(bytes);
  const stream = new PassThrough();
  s3MulterStorage({ get: () => undefined }, { folder: 'kyc', filenamePrefix: 'kyc' })
    ._handleFile({}, { originalname: 'cnic.jpg', stream }, (err) => { console.log(err ? err.message : 'ACCEPTED'); process.exit(0); });
  stream.end(bytes);
`;

describe('crafted upload', () => {
  it('is refused at once instead of freezing the server', () => {
    const run = spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', UPLOAD], {
      cwd: join(__dirname, '../../..'),
      env: { ...process.env, STORAGE_FILE: join(__dirname, 's3-multer-storage.ts') },
      timeout: 20_000, killSignal: 'SIGKILL', encoding: 'utf8',
    });
    expect(run.signal).toBeNull(); // SIGKILL here means the check hung
    expect(run.stdout).toContain('failed content verification');
  }, 30_000);
});
