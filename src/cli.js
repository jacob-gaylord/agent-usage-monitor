#!/usr/bin/env node
// @ts-check
import { collectSnapshot } from './collect.js';

/**
 * Print the usage snapshot as JSON to stdout. Handy for debugging the data sources or
 * feeding a statusline / other tooling:  `npm run snapshot` or `node src/cli.js`.
 */
const snapshot = collectSnapshot();
process.stdout.write(JSON.stringify(snapshot, null, 2) + '\n');
