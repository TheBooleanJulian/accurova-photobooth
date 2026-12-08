// Find a visitor's publicity copy from their download link, for removal requests.
// Usage: node scripts/publicity-key.mjs https://photobooth.accurova.com/d/<token>
// Prints the file name to look for under publicity/<date>/ in the R2 bucket.
// Must match publicityKey() in worker/index.js.
import { createHash } from 'node:crypto';

const input = process.argv[2] ?? '';
const token = input.split('/').filter(Boolean).pop() ?? '';
if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) {
  console.error('Pass the download link or its token.');
  process.exit(1);
}
console.log(`${createHash('sha256').update(token).digest('hex').slice(0, 32)}.jpg`);
