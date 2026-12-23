// Downloads the exported stages and objects that the look=game renderer reads into public/game-assets/.
// The files are Beat Saber game data: they are not committed and not covered by this repository's licence.
// Usage: node scripts/game-assets/download.ts [pack name ...]
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const HOST = 'https://cdn.envs.beatleader.com';
const CONCURRENCY = 4;
const root = resolve(import.meta.dirname, '../..');
const output = join(root, 'public/game-assets');

interface PackList {
  objects: string;
  packs: Record<string, string>;
}

async function readPackList(): Promise<PackList> {
  return JSON.parse(await readFile(join(import.meta.dirname, 'packs.json'), 'utf8'));
}

/** File names are <stem>.<first 12 hex digits of the sha256>.<extension>. */
function matchesName(name: string, bytes: Uint8Array) {
  return createHash('sha256')
    .update(bytes)
    .digest('hex')
    .startsWith(name.split('.')[1] ?? '-');
}

async function fetchVerified(name: string) {
  const path = join(output, name);
  const existing = await readFile(path).catch(() => undefined);
  if (existing !== undefined && matchesName(name, existing)) return { bytes: existing.length, skipped: true };
  const response = await fetch(`${HOST}/${name}`, {
    headers: { 'user-agent': 'asset-downloader/1.0', 'accept-encoding': 'identity' },
  });
  if (!response.ok) throw new Error(`${name}: HTTP ${String(response.status)}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!matchesName(name, bytes)) throw new Error(`${name}: the content does not match the hash in its name`);
  await writeFile(`${path}.part`, bytes);
  await rename(`${path}.part`, path);
  return { bytes: bytes.length, skipped: false };
}

const list = await readPackList();
const selected = new Set(process.argv.slice(2));
const wanted = [list.objects, ...Object.values(list.packs)].filter(
  (name) => selected.size === 0 || selected.has(name.split('.')[0] ?? ''),
);
await mkdir(output, { recursive: true });

const available = new Set<string>();
const failures: string[] = [];
let total = 0;
const queue = [...wanted];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
      try {
        const { bytes, skipped } = await fetchVerified(name);
        available.add(name);
        total += bytes;
        console.log(`${skipped ? 'kept' : 'got '} ${name} ${(bytes / 1e6).toFixed(1)} MB`);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
  }),
);

// A partial run keeps the entries of earlier runs.
const manifestPath = join(output, 'manifest.json');
const previous: Partial<PackList> = await readFile(manifestPath, 'utf8').then(JSON.parse, () => ({}));
const known = new Set([...available, previous.objects, ...Object.values(previous.packs ?? {})]);
const manifest = {
  objects: known.has(list.objects) ? list.objects : undefined,
  packs: Object.fromEntries(Object.entries(list.packs).filter(([, name]) => known.has(name))),
};
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${String(available.size)} files, ${(total / 1e6).toFixed(1)} MB in ${output}`);
if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
}
