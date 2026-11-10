#!/usr/bin/env node
// The id Chrome gives an unpacked extension (no "key" in its manifest): the
// first 32 hex digits of the SHA-256 of its folder's absolute path, written
// with the letters a–p instead of 0–f.
//   node native/extension-id.mjs path/to/extension
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function unpackedId(dir) {
  const hex = createHash('sha256').update(dir).digest('hex').slice(0, 32);
  return [...hex].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(unpackedId(realpathSync(resolve(process.argv[2] || '.'))));
}
