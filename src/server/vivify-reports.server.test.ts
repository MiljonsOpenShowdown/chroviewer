import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';

import { listVivifyReports, receiveVivifyReport } from './vivify-reports.server';

let directory = '';

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'vivify-reports-'));
  vi.stubEnv('VIVIFY_REPORT_DIR', directory);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

const post = (body: unknown, headers: Record<string, string> = { origin: 'https://viewer.example' }) =>
  receiveVivifyReport(
    new Request('http://localhost:4000/api/vivify-report', {
      method: 'POST',
      headers: { host: 'viewer.example', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );

const list = async () => (await listVivifyReports()).text();

test('the newest report replaces the map, an empty one removes it, and equal gaps are one', async () => {
  // a broken file counts as empty
  await writeFile(join(directory, 'reports.json'), '{');
  await post({ map: 'AAA', messages: ['old'] });
  await post({ map: 'aaa', messages: ['videos (3)', 'two\nlines'] });
  await post({ map: 'bbb', messages: ['videos (12)'] });
  await post({ map: 'ccc', messages: ['gone'] });
  await post({ map: 'ccc', messages: [] });
  const text = await list();
  expect(text).toContain('2 maps: videos\n  aaa, bbb\n1 maps: two lines\n  aaa\n');
  expect(text).toContain('  - videos (3)\n  - two lines');
  expect(text).not.toMatch(/old|gone|ccc/);
});

test('keeps the 1000 newest maps', async () => {
  const reports = Array.from({ length: 1000 }, (_, i) => ({ map: `${String(i)}f`, at: '', messages: ['x'] }));
  await writeFile(join(directory, 'reports.json'), JSON.stringify(reports));
  await post({ map: 'abc', messages: ['x'] });
  const text = await list();
  expect(text).toContain('(1000 maps with a report)');
  expect(text).not.toMatch(/^0f /m);
  expect(text).toMatch(/^1f /m);
});

test('refuses other origins and bodies that are not a report', async () => {
  const report = { map: 'abc', messages: ['x'] };
  expect((await post(report, {})).status).toBe(403);
  expect((await post(report, { origin: 'https://elsewhere.example' })).status).toBe(403);
  expect((await post(report, { origin: 'https://viewer.example', 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  const proxied = { origin: 'https://public.example', 'x-forwarded-host': 'public.example' };
  expect((await post({ map: 'not a key', messages: [] })).status).toBe(400);
  expect((await post({ map: 'abc', messages: ['x'.repeat(301)] })).status).toBe(400);
  expect((await post('x'.repeat(100_001))).status).toBe(413);
  expect(await list()).toContain('(0 maps');
  expect((await post(report, proxied)).status).toBe(204);
  expect(await list()).toContain('(1 maps');
});
