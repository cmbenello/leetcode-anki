#!/usr/bin/env node
// Refresh the bundled Codeforces catalog snapshot (extension/data/cf-catalog.json).
//
// Every rated problem with its rating, tags and solve count, in the compact
// shape lib/codeforces.js reads. The background worker refreshes it from the
// API weekly; the snapshot means the ICPC curriculum works offline from the
// first run.
//
//   node scripts/update-cf-catalog.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fetchCfCatalog } from '../extension/lib/codeforces.js';

const out = fileURLToPath(new URL('../extension/data/cf-catalog.json', import.meta.url));
const snap = await fetchCfCatalog();
if (snap.rows.length < 5000) throw new Error(`suspiciously small catalog (${snap.rows.length}); not writing`);
writeFileSync(out, JSON.stringify(snap));
console.log(`wrote ${snap.rows.length} problems (${snap.tags.length} tags) to ${out}`);
