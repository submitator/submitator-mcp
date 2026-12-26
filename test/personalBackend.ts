// A stand-in for the API of a personal session. It answers from
// fixtures/personal.json (invented products and directories) and keeps the
// rules of the submissions endpoint, so the list a second call reads shows
// what an earlier one added.
import { readFileSync } from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createRemoteHandler } from '../src/http.js';
import { json, PERSONAL_SECRET } from './helpers.js';
import { accessToken, NOW, ring } from './tokens.js';

export const ACME = 'prj_Acme000000000000000000';

const FIXTURE = readFileSync(new URL('./fixtures/personal.json', import.meta.url), 'utf8');
export const personalData = (): any => JSON.parse(FIXTURE);

// The id of a directory in the fixture, by its name.
export const idOf = (name: string) => `dir_${name.replace(/ /g, '').padEnd(22, '0')}`;

export const failed = (status: number, code: string, message: string, headers: Record<string, string> = {}) =>
  json({ error: { code, message, request_id: 'req-from-the-api' } }, status, headers);

export type Answer = (request: Request) => Response | undefined | Promise<Response | undefined>;

export interface Backend {
  fetch: typeof fetch;
  calls: Request[];
  // What was posted to the submissions endpoint.
  posted: unknown[];
  data: any;
  answer: Answer | undefined;
}

// `change` alters the answers before the test; `backend.answer`, when set,
// replaces the answer of any request it knows.
export function personalBackend(change: (data: any) => void = () => {}, answer?: Answer): Backend {
  const data = personalData();
  change(data);
  const backend: Backend = {
    data,
    calls: [],
    posted: [],
    answer,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      backend.calls.push(request.clone());
      if (request.method === 'POST' && request.url.endsWith('/submissions')) backend.posted.push(await request.clone().json());
      return (await backend.answer?.(request.clone())) ?? respond(data, request);
    }) as typeof fetch,
  };
  return backend;
}

async function respond(data: any, request: Request): Promise<Response> {
  const { origin, pathname } = new URL(request.url);
  const path = pathname.replace('/internal/mcp', '');
  if (origin !== 'https://api.submitator.com' || path === pathname) return failed(404, 'not_found', 'Not a personal path.');
  const known = data.project.project.id;
  switch (`${request.method} ${path.replace(known, ':id')}`) {
    case 'GET /account':
      return json(data.account);
    case 'GET /projects':
      return json(data.projects);
    case 'GET /projects/:id':
      return json(data.project);
    case 'GET /projects/:id/directories':
      return json(data.directories);
    case 'POST /projects/:id/submissions':
      return submit(data, await request.json());
    case 'GET /projects/:id/listings':
      return json(data.listings);
    case 'GET /projects/:id/badge':
      return json(data.badge);
    case 'POST /projects/:id/badge/verify':
      return json(data.verified);
    default:
      return failed(404, 'not_found', `No project ${path.split('/')[2]} in this account.`);
  }
}

function submit(data: any, body: any): Response {
  const unknown = Object.keys(body).filter((key) => key !== 'directory_ids' && key !== 'confirm_count');
  if (unknown.length > 0) return failed(400, 'unknown_parameter', `Unknown parameter: ${unknown.join(', ')}.`);
  const { credits, directories } = data.directories;
  const named = directories.filter((row: any) => body.directory_ids.includes(row.id));
  const fresh = named.filter((row: any) => row.state !== 'listed');
  if (named.length !== body.directory_ids.length || fresh.some((row: any) => row.state === 'locked')) {
    return failed(422, 'invalid_directories', 'Some of these cannot be taken. Nothing was submitted.');
  }
  if (fresh.length > 0 && fresh.length !== body.confirm_count) {
    return failed(409, 'count_changed', 'The number of new directories is not the one you agreed to. Nothing was submitted.');
  }
  if (!credits.unlimited && fresh.length > credits.free) return failed(422, 'insufficient_credits', 'Not enough credits.');
  for (const row of fresh) row.state = 'listed';
  credits.held += fresh.length;
  if (!credits.unlimited) {
    credits.free -= fresh.length;
    data.directories.pick_limit = Math.min(credits.free, 200);
  }
  const later = fresh.filter((row: any) => row.waits_for_dr).length;
  const started = Math.min(fresh.length - later, 5);
  // The project's whole queue, with what was in it before this call.
  const queue = data.listings.counts;
  queue.queued += fresh.length - later - started;
  return json(
    {
      added: fresh.length,
      already_listed: named.length - fresh.length,
      started,
      waiting: queue.queued,
      waiting_for_dr: later,
      limit_reached: started === 5,
      paused: false,
      pace: { per_day: 5 },
      credits,
    },
    202,
  );
}

export type Protocol = '2025' | '2026';

export interface Session {
  client: Client;
  // What the server answered over HTTP, in order.
  responses: Response[];
  // The questions the client showed its user.
  questions: string[];
}

// The SDK's own client, signed in with a personal access token. `say` is the
// person's answer to a question; without it the client cannot ask.
export async function signIn(
  backend: Pick<Backend, 'fetch'>,
  options: { protocol?: Protocol; say?: 'yes' | 'no' | 'dismiss'; token?: string; onError?: (error: unknown) => void } = {},
): Promise<Session> {
  const remote = createRemoteHandler({
    allowedHosts: ['mcp.submitator.com'],
    fetch: backend.fetch,
    oauth: ring,
    now: () => NOW,
    ...(options.onError ? { onError: options.onError } : {}),
  });
  const responses: Response[] = [];
  const questions: string[] = [];
  const client = new Client(
    { name: 'Vitest App', version: '1.0.0' },
    {
      capabilities: options.say ? { elicitation: {} } : {},
      ...(options.protocol === '2025' ? {} : { versionNegotiation: { mode: { pin: '2026-07-28' } } }),
    },
  );
  if (options.say) {
    client.setRequestHandler('elicitation/create', async (request) => {
      questions.push(request.params.message);
      return options.say === 'dismiss' ? { action: 'cancel' } : { action: 'accept', content: { confirm: options.say === 'yes' } };
    });
  }
  await client.connect(
    new StreamableHTTPClientTransport(new URL('https://mcp.submitator.com/mcp'), {
      fetch: async (url, init) => {
        const response = await remote(new Request(url, init));
        responses.push(response.clone());
        return response;
      },
      requestInit: { headers: { Authorization: `Bearer ${options.token ?? accessToken({ key: PERSONAL_SECRET })}`, 'User-Agent': 'vitest-ua/1.0' } },
    }),
  );
  return { client, responses, questions };
}
