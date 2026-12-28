// Sandbox entrypoint: copy PREDICTED.json byte-for-byte to the output dir.
// Runs offline with no secrets; the live bot runs outside the sandbox.
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const candidates = [join(here, 'PREDICTED.json'), '/bot/PREDICTED.json', 'PREDICTED.json'];
const source = candidates.find((p) => existsSync(p));
if (!source) throw new Error('PREDICTED.json not found');
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
mkdirSync(outDir, { recursive: true });
copyFileSync(source, join(outDir, 'PREDICTED.json'));
