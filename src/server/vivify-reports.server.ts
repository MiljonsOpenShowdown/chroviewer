import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

/** What the viewer does not draw of Vivify maps, as the viewers report it. Anyone can post: untrusted text. */

const MAX_MAPS = 1000;
// 60 messages of 300 characters with room for UTF-8 and escapes
const MAX_BODY_BYTES = 100_000;

const reportSchema = z.object({
  map: z
    .string()
    .regex(/^([0-9a-f]{1,16}|[0-9a-f]{40})$/i)
    .toLowerCase(),
  messages: z
    .array(
      z
        .string()
        .max(300)
        // no control or direction characters, so that a message stays one line of the list
        .transform((message) => message.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim()),
    )
    .max(60),
});

const storeSchema = z.array(z.object({ map: z.string(), at: z.string(), messages: z.array(z.string()) }));

const textHeaders = {
  'cache-control': 'no-store',
  'content-type': 'text/plain; charset=utf-8',
  'x-content-type-options': 'nosniff',
};

const answer = (status: number) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });

let writes: Promise<unknown> = Promise.resolve();

async function readReports(directory: string) {
  try {
    return storeSchema.parse(JSON.parse(await readFile(join(directory, 'reports.json'), 'utf8')));
  } catch {
    return [];
  }
}

function saveReport(directory: string, { map, messages }: z.infer<typeof reportSchema>) {
  const save = async () => {
    const reports = (await readReports(directory)).filter((report) => report.map !== map);
    const shown = messages.filter((message) => message !== '');
    if (shown.length > 0) reports.push({ map, at: new Date().toISOString(), messages: shown });
    await mkdir(directory, { recursive: true });
    const temporary = join(directory, 'reports.json.tmp');
    await writeFile(temporary, JSON.stringify(reports.slice(-MAX_MAPS)));
    await rename(temporary, join(directory, 'reports.json'));
  };
  const result = writes.then(save);
  writes = result.catch(() => undefined);
  return result;
}

/** CORS is open on this server, so a page elsewhere could otherwise post from its visitors' browsers. */
function isSameOrigin({ headers, url }: Request) {
  // set by the browser, a page cannot change it
  const site = headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return false;
  const origin = URL.parse(headers.get('origin') ?? '');
  if (origin === null) return false;
  const forwarded = headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  return [forwarded, headers.get('host'), new URL(url).host].includes(origin.host);
}

/** The body as text, or null when it is over the limit. */
async function readLimited(request: Request) {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return null;
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

export async function receiveVivifyReport(request: Request) {
  if (!isSameOrigin(request)) return answer(403);
  const directory = process.env.VIVIFY_REPORT_DIR;
  if (!directory) return answer(204);
  const body = await readLimited(request);
  if (body === null) return answer(413);
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return answer(400);
  }
  const report = reportSchema.safeParse(json);
  if (!report.success) return answer(400);
  await saveReport(directory, report.data);
  return answer(204);
}

export async function listVivifyReports() {
  const directory = process.env.VIVIFY_REPORT_DIR;
  const reports = directory ? await readReports(directory) : [];
  const gaps = new Map<string, Set<string>>();
  for (const { map, messages } of reports) {
    for (const message of messages) {
      // without counts, so that maps with the same gap are together
      const gap = message.replace(/ \(\d+\)/g, '');
      gaps.set(gap, (gaps.get(gap) ?? new Set()).add(map));
    }
  }
  const lines = [
    `Gaps, the most maps first (${String(reports.length)} maps with a report)`,
    '',
    ...[...gaps]
      .sort(([a, x], [b, y]) => y.size - x.size || a.localeCompare(b))
      .flatMap(([gap, maps]) => [`${String(maps.size)} maps: ${gap}`, `  ${[...maps].join(', ')}`]),
    '',
    'Maps, the newest first',
    ...reports
      .toReversed()
      .flatMap(({ map, at, messages }) => ['', `${map}  ${at}`, ...messages.map((message) => `  - ${message}`)]),
  ];
  return new Response(`${lines.join('\n')}\n`, { headers: textHeaders });
}
