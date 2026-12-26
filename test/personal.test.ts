// A person's own account: one address with the agencies, another access token
// and another set of tools. The whole path, from the token to our API and
// back, through the SDK's own client on both protocols.
import { afterEach, describe, expect, it } from 'vitest';
import { createRemoteHandler } from '../src/http.js';
import { PERSONAL_INSTRUCTIONS } from '../src/instructions.personal.js';
import { TOOLS } from '../src/tools/index.js';
import { PERSONAL_TOOLS } from '../src/tools/personal/index.js';
import { VERSION } from '../src/version.js';
import { json, LIVE_KEY, PERSONAL_SECRET, textOf } from './helpers.js';
import { ACME, type Answer, type Backend, failed, idOf, personalBackend, type Protocol, type Session, signIn } from './personalBackend.js';
import { accessToken, NOW, ring } from './tokens.js';

const NAMES = [
  'whoami',
  'list_projects',
  'get_project',
  'project_directories',
  'preview_launch',
  'add_directories',
  'list_listings',
  'get_badge',
  'verify_badge',
];
const AGENCY_ONLY = TOOLS.map((tool) => tool.name).filter((name) => !NAMES.includes(name));
const ENDPOINT = 'https://mcp.submitator.com/mcp';

const open: Session[] = [];
afterEach(async () => {
  for (const session of open.splice(0)) await session.client.close();
});

async function person(backend: Backend, options: Parameters<typeof signIn>[1] = {}): Promise<Session> {
  const session = await signIn(backend, options);
  open.push(session);
  return session;
}

const acmeOnly = { project_id: ACME };

function pairs(headers: Headers | undefined): string[] {
  const list: string[] = [];
  headers?.forEach((value, name) => list.push(`${name}: ${value}`));
  return list;
}

describe.each<Protocol>(['2025', '2026'])('a personal session of a %s client', (protocol) => {
  it('has its own nine tools and instructions, and no prompts', async () => {
    const { client } = await person(personalBackend(), { protocol });
    expect(client.getNegotiatedProtocolVersion()).toBe(protocol === '2026' ? '2026-07-28' : '2025-11-25');
    expect(client.getServerVersion()).toEqual({ name: 'submitator', title: 'Submitator', version: VERSION });
    expect(client.getInstructions()).toBe(PERSONAL_INSTRUCTIONS);
    expect(client.getServerCapabilities()).toEqual({ tools: { listChanged: false } });
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(NAMES);
  });

  it('answers each tool', async () => {
    const backend = personalBackend();
    const { client } = await person(backend, { protocol });
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, `${name}: ${textOf(result)}`).toBeFalsy();
      // The text the model reads is the structured content, whole.
      expect(JSON.parse(textOf(result))).toEqual(result.structuredContent);
      return result.structuredContent as any;
    };

    expect(await call('whoami')).toEqual({
      access: 'full',
      connected_app: 'Claude',
      connected_at: '2026-12-20T09:30:00Z',
      projects: 3,
      free_credits: 46,
      unlimited_projects: 1,
      unused_plans: 1,
    });

    const credits = { total: 50, used: 3, held: 1, free: 46 };
    const acme = {
      id: ACME,
      name: 'Acme',
      url: 'https://acme.example',
      status: 'submitting',
      dr: 12,
      credits,
      listings: { confirmed: 2, submitted: 1, queued: 1, rejected: 1 },
    };
    expect((await call('list_projects')).projects).toEqual([
      acme,
      // No plan: no credits.
      { id: 'prj_Quarry0000000000000000', name: 'Quarry', url: 'https://quarry.example', status: 'draft', dr: 0, listings: {} },
      {
        id: 'prj_Lantern000000000000000',
        name: 'Lantern',
        url: 'https://lantern.example',
        status: 'paused',
        dr: 24,
        credits: { unlimited: true, used: 140, held: 60 },
        listings: { confirmed: 120, submitted: 20, queued: 60 },
      },
    ]);

    const app = 'https://app.submitator.com/projects/11111111-2222-4333-8444-555555555555';
    expect((await call('get_project', acmeOnly)).project).toEqual({
      ...acme,
      needs_from_you: [
        {
          code: 'install_badge',
          message: 'Put the Submitator badge on https://acme.example: directories that ask for a badge stay closed until we see it there.',
          url: `${app}/badges`,
        },
      ],
      pace: { per_day: 5 },
      auto_assign: false,
      badge: 'not_verified',
      tagline: 'Notes that file themselves',
      category: 'productivity',
      pricing_model: 'freemium',
      marks: ['ai'],
      results_url: `${app}/results`,
    });

    const list = await call('project_directories', { ...acmeOnly, limit: 3 });
    expect(list).toMatchObject({
      project: ACME,
      dr: 12,
      credits,
      pick_limit: 46,
      counts: { suggested: 24, open: 5, locked: 4, listed: 5 },
      next_offset: 3,
    });
    expect(list.directories).toHaveLength(3);
    expect(list.directories[0]).toEqual({
      id: idOf('Alder Index'),
      name: 'Alder Index',
      url: 'https://alder-index.example',
      dr: 48,
      monthly_organic_visits: 6576,
      topic: 'startups',
      backlink: 'nofollow',
      state: 'suggested',
    });

    const request = { ...acmeOnly, directories: { best: 2 } };
    const preview = await call('preview_launch', request);
    expect(preview).toEqual({
      project: { id: ACME, name: 'Acme', url: 'https://acme.example' },
      would_submit: 2,
      preview_code: expect.stringMatching(/^[0-9a-f]{8}$/),
      credits: { takes: 2, free: 46, left: 44 },
      directories: [
        { id: idOf('Alder Index'), name: 'Alder Index', dr: 48, backlink: 'nofollow' },
        { id: idOf('Birch Index'), name: 'Birch Index', dr: 82, backlink: 'nofollow' },
      ],
      next: `Show the user: 2 directories for Acme (https://acme.example), 2 of 46 free credits. If they agree, call add_directories with the same arguments, confirm_selected: 2 and preview_code: "${preview.preview_code}".`,
    });

    expect(await call('add_directories', { ...request, confirm_selected: 2, preview_code: preview.preview_code })).toEqual({
      project: { id: ACME, name: 'Acme', url: 'https://acme.example' },
      added: 2,
      started: 2,
      // Opal Office, in the queue since before.
      waiting: 1,
      waiting_for_dr: 0,
      limit_reached: false,
      paused: false,
      pace: { per_day: 5 },
      credits: { total: 50, used: 3, held: 3, free: 44 },
      next: 'get_project has the progress counts, list_listings has each listing with its status.',
    });
    expect(backend.posted).toEqual([{ directory_ids: [idOf('Alder Index'), idOf('Birch Index')], confirm_count: 2 }]);

    expect(await call('list_listings', { ...acmeOnly, status: 'confirmed' })).toEqual({
      project: ACME,
      counts: { confirmed: 2, submitted: 1, queued: 1, rejected: 1 },
      listings: [
        {
          directory: 'Amber Atlas',
          directory_id: idOf('Amber Atlas'),
          dr: 67,
          status: 'confirmed',
          backlink: 'dofollow',
          live_url: 'https://amber-atlas.example/p/acme',
          submitted_at: '2026-12-01T10:00:00Z',
          confirmed_at: '2026-12-03T08:00:00Z',
        },
        {
          directory: 'Coral Corner',
          directory_id: idOf('Coral Corner'),
          dr: 59,
          status: 'confirmed',
          backlink: 'nofollow',
          proof_url: 'https://files.example/coral-corner.png',
          submitted_at: '2026-12-02T10:00:00Z',
          confirmed_at: '2026-12-05T08:00:00Z',
        },
      ],
    });

    expect((await call('get_badge', acmeOnly)).badge).toEqual({
      status: 'not_verified',
      listings_waiting: 2,
      install_prompt: expect.stringContaining('Put the badges on my homepage'),
      check_command: 'curl -sL https://acme.example | grep -c data-sbm-ref',
      url: `${app}/badges`,
    });
    expect(await call('verify_badge', acmeOnly)).toEqual({ badge: { status: 'verified', listings_rechecking: 2 } });
    // The next check, when one of the two directories has its own badge there.
    backend.data.verified = { badge: { status: 'verified', listings_restarted: 1, listings_waiting: 1 } };
    expect(await call('verify_badge', acmeOnly)).toEqual(backend.data.verified);
    // A site the API could not open: verified, and it says that nobody looked.
    backend.data.verified = { badge: { status: 'verified', note: 'We could not open https://acme.example.' } };
    expect(await call('verify_badge', acmeOnly)).toEqual(backend.data.verified);
  });

  it('says that an agency tool is for agencies, whatever its arguments, and never lists it', async () => {
    const backend = personalBackend();
    const { client } = await person(backend, { protocol });
    expect(AGENCY_ONLY).toContain('create_project');
    for (const name of AGENCY_ONLY) {
      const result = await client.callTool({ name, arguments: { project_id: 'not-an-id' } });
      expect(result.isError, name).toBe(true);
      expect(textOf(result)).toBe(
        `${name} works for agency accounts only. This is a personal account: ${NAMES.join(', ')}. ` +
          'If the app lists other tools, it read them before this sign-in: refresh its tool list and start a new chat.',
      );
    }
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(NAMES);
    expect(backend.calls).toHaveLength(0);
  });

  it('still answers "not found" for a tool nobody has', async () => {
    const { client } = await person(personalBackend(), { protocol });
    await expect(client.callTool({ name: 'delete_everything', arguments: {} })).rejects.toThrow(/not found/);
  });

  it('sends the secret of the token to the personal API, tagged like any call, and never the token', async () => {
    const backend = personalBackend();
    const token = accessToken({ key: PERSONAL_SECRET });
    const { client } = await person(backend, { protocol, token });
    await client.callTool({ name: 'whoami', arguments: {} });
    expect(backend.calls).toHaveLength(1);
    const [request] = backend.calls;
    expect(request?.url).toBe('https://api.submitator.com/internal/mcp/account');
    expect(request?.headers.get('authorization')).toBe(`Bearer ${PERSONAL_SECRET}`);
    expect(request?.headers.get('user-agent')).toBe(`submitator-mcp/${VERSION}`);
    // A 2026 client names itself in every request, a 2025 one only in its User-Agent.
    expect(request?.headers.get('x-request-id')).toMatch(protocol === '2026' ? /^mcp-h-vitest-app-[0-9a-f-]{36}$/ : /^mcp-h-vitest-ua-[0-9a-f-]{36}$/);
    expect(pairs(request?.headers).join('\n')).not.toContain(token);
  });

  it('turns signed_out into a 401 that starts a new sign-in', async () => {
    const { client, responses } = await person(personalBackend(undefined, () => failed(401, 'signed_out', 'You are signed out.')), { protocol });
    await expect(client.callTool({ name: 'whoami', arguments: {} })).rejects.toThrow();
    expect(responses.at(-1)?.status).toBe(401);
    expect(responses.at(-1)?.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it("passes the API's other refusals on in its own words, with no advice for agencies", async () => {
    const refusals: Array<[Answer, string]> = [
      [
        () => failed(403, 'plan_required', 'MCP comes with any Submitator plan, and this account has none now. Choose one: https://app.submitator.com/payment'),
        'plan_required (HTTP 403): MCP comes with any Submitator plan, and this account has none now. Choose one: https://app.submitator.com/payment\nRequest id: req-from-the-api',
      ],
      [
        () => failed(403, 'permission_denied', 'This connection is read only.'),
        'permission_denied (HTTP 403): This connection is read only.\nRequest id: req-from-the-api',
      ],
      [
        () => failed(429, 'rate_limited', 'That is a lot of requests for one hour.', { 'retry-after': '1200' }),
        'rate_limited (HTTP 429): That is a lot of requests for one hour.\nRetry after 1200 seconds.\nRequest id: req-from-the-api',
      ],
    ];
    const backend = personalBackend();
    const { client } = await person(backend, { protocol });
    for (const [answer, text] of refusals) {
      backend.answer = answer;
      const result = await client.callTool({ name: 'whoami', arguments: {} });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe(text);
    }
  });
});

describe('a personal tools/list', () => {
  // [readOnlyHint, destructiveHint, openWorldHint]. Clients decide on these
  // whether to ask before a call: changing one is a decision.
  const HINTS: Record<string, [boolean, boolean, boolean]> = {
    whoami: [true, false, false],
    list_projects: [true, false, false],
    get_project: [true, false, false],
    project_directories: [true, false, false],
    preview_launch: [true, false, false],
    add_directories: [false, true, true],
    list_listings: [true, false, false],
    get_badge: [true, false, false],
    verify_badge: [false, false, true],
  };

  it('gives every tool a title, a description and the pinned hints', async () => {
    const { client } = await person(personalBackend());
    for (const tool of (await client.listTools()).tools) {
      const { readOnlyHint, destructiveHint, openWorldHint, idempotentHint, title } = tool.annotations ?? {};
      expect([readOnlyHint, destructiveHint, openWorldHint], tool.name).toEqual(HINTS[tool.name]);
      expect(idempotentHint, tool.name).toBe(readOnlyHint ? undefined : true);
      expect(title, tool.name).toBe(tool.title);
      expect(tool.description?.length, tool.name).toBeGreaterThan(40);
    }
  });

  it('has only names the agency has too', () => {
    expect(PERSONAL_TOOLS.map((tool) => tool.name)).toEqual(NAMES);
    expect(NAMES.filter((name) => !TOOLS.some((tool) => tool.name === name))).toEqual([]);
  });

  // One address, two lists: nothing between us and the client may keep one
  // person's list for somebody else.
  it('is private and never cached', async () => {
    const { client, responses } = await person(personalBackend());
    await client.listTools();
    expect((await responses.at(-1)?.json()).result).toMatchObject({ cacheScope: 'private', ttlMs: 0 });
  });
});

describe('a personal secret outside its access token', () => {
  function server() {
    const backend = personalBackend();
    const remote = createRemoteHandler({ allowedHosts: ['mcp.submitator.com'], fetch: backend.fetch, oauth: ring, now: () => NOW });
    const post = async (method: string, params: unknown, headers: Record<string, string>) => {
      const response = await remote(
        new Request(ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', ...headers },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        }),
      );
      return { status: response.status, headers: pairs(response.headers), body: await response.text() };
    };
    return { backend, post };
  }

  const REQUESTS: Array<[string, unknown]> = [
    ['initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } }],
    ['tools/list', {}],
    ['tools/call', { name: 'whoami', arguments: {} }],
    ['tools/call', { name: 'create_project', arguments: { url: 'https://acme.example' } }],
  ];

  it.each([
    ['Authorization: Bearer', (value: string) => ({ authorization: `Bearer ${value}` })],
    ['Authorization alone', (value: string) => ({ authorization: value })],
    ['X-API-Key', (value: string) => ({ 'x-api-key': value })],
    ['X-API-Key, next to a personal token', (value: string) => ({ 'x-api-key': value, authorization: `Bearer ${accessToken({ key: PERSONAL_SECRET })}` })],
  ])('is a malformed key in %s: no request leaves', async (_name, headers) => {
    const { backend, post } = server();
    for (const [method, params] of REQUESTS) {
      const personal = await post(method, params, headers(PERSONAL_SECRET));
      // Exactly what any other malformed key gets.
      expect(personal, method).toEqual(await post(method, params, headers('sbm_live_short')));
      if (method === 'tools/call') expect(personal.body).toContain('not a whole Submitator agency key');
    }
    expect(backend.calls).toHaveLength(0);
  });

  it('does not open anything when a token holds only a part of it', async () => {
    const { backend, post } = server();
    for (const key of [PERSONAL_SECRET.slice(0, -1), `${PERSONAL_SECRET}x`, `${PERSONAL_SECRET}\n`, 'sbm_me_', ` ${PERSONAL_SECRET}`]) {
      const answer = await post('tools/call', { name: 'whoami', arguments: {} }, { authorization: `Bearer ${accessToken({ key })}` });
      expect(answer.status, JSON.stringify(key)).toBe(401);
    }
    expect(backend.calls).toHaveLength(0);
  });

  it('leaves the agency server as it is for the next request', async () => {
    const { post } = server();
    const list = async (headers: Record<string, string>) => (await post('tools/list', {}, headers)).body;
    const before = await list({ authorization: `Bearer ${LIVE_KEY}` });
    expect(await list({ authorization: `Bearer ${accessToken({ key: PERSONAL_SECRET })}` })).not.toBe(before);
    expect(await list({ authorization: `Bearer ${LIVE_KEY}` })).toBe(before);
    // And nothing of either list without a sign-in.
    expect(await list({})).toContain('"error":"unauthorized"');
  });
});

describe('inside a personal tool', () => {
  it('get_project says so when nothing waits for the person', async () => {
    const { client } = await person(personalBackend((data) => (data.project.project.needs_from_you = [])));
    const result = await client.callTool({ name: 'get_project', arguments: acmeOnly });
    expect((result.structuredContent as any).project.needs_from_you).toEqual([]);
  });

  it('an answer in another shape becomes a plain error, and the cause goes to the log only', async () => {
    const errors: unknown[] = [];
    const { client } = await person(personalBackend(undefined, () => json({ surprise: 'https://elsewhere.example' })), { onError: (error) => errors.push(error) });
    const result = await client.callTool({ name: 'list_projects', arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('list_projects failed inside the MCP server. Try again; if it repeats, report it with the time of the call.');
    expect(errors).toHaveLength(1);
  });

  it('a field the API adds later never reaches the model', async () => {
    const mark = (value: any): void => {
      if (typeof value !== 'object' || value === null) return;
      for (const item of Object.values(value)) mark(item);
      if (!Array.isArray(value)) value.surprise = 'not for the model';
    };
    const backend = personalBackend(mark);
    const { client } = await person(backend);
    const request = { ...acmeOnly, directories: { best: 3 } };
    const preview = (await client.callTool({ name: 'preview_launch', arguments: request })).structuredContent as any;
    const calls: Array<[string, Record<string, unknown>]> = [
      ['whoami', {}],
      ['list_projects', {}],
      ['get_project', acmeOnly],
      ['project_directories', { ...acmeOnly, states: ['suggested', 'open', 'locked', 'listed'] }],
      ['preview_launch', request],
      ['add_directories', { ...request, confirm_selected: 3, preview_code: preview.preview_code }],
      ['list_listings', acmeOnly],
      ['get_badge', acmeOnly],
      ['verify_badge', acmeOnly],
    ];
    expect(calls.map(([name]) => name)).toEqual(NAMES);
    for (const [name, args] of calls) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, `${name}: ${textOf(result)}`).toBeFalsy();
      expect(JSON.stringify(result), name).not.toContain('surprise');
    }
  });
});
