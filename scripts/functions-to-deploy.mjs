#!/usr/bin/env node
// usage: node scripts/functions-to-deploy.mjs <file with one changed path per line>
// Prints one function slug per line; the reasons go to stderr.
import { readFileSync } from 'node:fs';
import { functionsToDeploy } from './lib/functions-to-deploy.mjs';

const { slugs, notes } = functionsToDeploy(process.cwd(), readFileSync(process.argv[2], 'utf8').split('\n'));
for (const note of notes) console.error(note);
if (slugs.length) console.log(slugs.join('\n'));
