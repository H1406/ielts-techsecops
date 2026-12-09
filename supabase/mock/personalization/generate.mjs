#!/usr/bin/env node
// Writes seed.sql, wipe.sql and ground_truth.json for the personalization mock tenant (see README.md).
//   node supabase/mock/personalization/generate.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedSql, wipeScript, truth, stats } from './build.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
writeFileSync(join(HERE, 'seed.sql'), seedSql(readFileSync(join(HERE, 'schema.sql'), 'utf8')));
writeFileSync(join(HERE, 'wipe.sql'), wipeScript());
writeFileSync(join(HERE, 'ground_truth.json'), JSON.stringify(truth, null, 2) + '\n');
console.log(JSON.stringify(stats));
