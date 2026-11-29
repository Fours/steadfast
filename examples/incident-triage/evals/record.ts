// Writes the example's recorded cases to recordings/, one JSON file each. `npm run example:record`
// builds the package and runs this against dist/. Recordings are made on the testkit from the
// scripted models, so the same code makes the same files, and test/incident/recordings.test.ts
// checks the committed ones are current. Commit new ones on their own, as milestone 4 says.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASES, recordCase } from './cases.ts';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, 'recordings');
mkdirSync(out, { recursive: true });
for (const name of CASES) {
  const recording = await recordCase(name);
  const file = resolve(out, `${name}.json`);
  writeFileSync(file, `${JSON.stringify(recording, null, 2)}\n`);
  console.log(`${name}: ${String(recording.runs.length)} runs, written to ${file}`);
}
