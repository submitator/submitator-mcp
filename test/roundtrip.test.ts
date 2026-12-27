// The whole protocol path, through the SDK's own client: a 2026 client over
// Streamable HTTP, a 2025 client with raw JSON-RPC, the question before a
// live launch on each transport, and the remote guards.
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { createRemoteHandler } from '../src/http.js';
import { parseKey } from '../src/key.js';
import { createServer } from '../src/server.js';
import { example, fakeFetch, json, LIVE_KEY, TEST_KEY } from './helpers.js';

const ENDPOINT = 'https://mcp.submitator.com/mcp';

function upstream() {
  const calls: Request[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push(request);
    const path = new URL(request.url).pathname;
    if (path === '/v1/ping') return json(example('getPing'));
    if (path === '/v1/account') return json(example('getAccount'));
    return json({ error: { code: 'route_not_found', message: path } }, 404);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

async function connect(headers: Record<string, string> = {}, options: { modern?: boolean; name?: string } = {}) {
  const api = upstream();
  const remote = createRemoteHandler({ allowedHosts: ['mcp.submitator.com'], fetch: api.fetch });
  const transport = new StreamableHTTPClientTransport(new URL(ENDPOINT), {
    fetch: (url, init) => remote(new Request(url, init)),
    requestInit: { headers },
  });
  const client = new Client(
    { name: options.name ?? 'Claude Code', version: '9.9.9' },
    options.modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {},
  );
  await client.connect(transport);
  return { client, api };
}

describe('a 2026 client over HTTP', () => {
  it('without OAuth set up, negotiates 2026-07-28, lists the live tools without a key and explains how to get one', async () => {
    const { client } = await connect({}, { modern: true });
    expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain('launch_project');
    expect(names).toContain('create_share_link');
    expect(names).not.toContain('save_report_file');
    expect(names).not.toContain('advance_test_listing');
    expect(client.getInstructions()).toContain('preview_launch');
    const result = await client.callTool({ name: 'whoami', arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('agency console');
    await client.close();
  });

  it('forwards the key as a Bearer token and tags the request with the client name it sends', async () => {
    const { client, api } = await connect({ Authorization: `Bearer ${TEST_KEY}`, 'User-Agent': 'ua-only/1.0' }, { modern: true, name: 'Envelope Name' });
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain('advance_test_listing');
    expect(names).not.toContain('create_share_link');
    const result = await client.callTool({ name: 'whoami', arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ mode: 'test' });
    expect(api.calls[0]?.headers.get('authorization')).toBe(`Bearer ${TEST_KEY}`);
    expect(api.calls[0]?.headers.get('x-request-id')).toMatch(/^mcp-h-envelope-name-/);
    await client.close();
  });

  it('rejects bad arguments before any API call', async () => {
    const { client, api } = await connect({ Authorization: `Bearer ${TEST_KEY}` }, { modern: true });
    const result = await client.callTool({ name: 'get_project', arguments: { project_id: 'not-an-id' } });
    expect(result.isError).toBe(true);
    expect(api.calls).toHaveLength(0);
    await client.close();
  });
});

describe('a 2025 client over HTTP', () => {
  it('works statelessly, and is named by its User-Agent', async () => {
    const { client, api } = await connect({ Authorization: `Bearer ${TEST_KEY}`, 'User-Agent': 'ua-only/1.0' });
    expect(client.getNegotiatedProtocolVersion()).not.toBe('2026-07-28');
    expect((await client.callTool({ name: 'whoami', arguments: {} })).isError).toBeFalsy();
    expect(api.calls[0]?.headers.get('x-request-id')).toMatch(/^mcp-h-ua-only-/);
    await client.close();
  });

  it('does not take an HTTP library for the client', async () => {
    const { client, api } = await connect({ Authorization: `Bearer ${TEST_KEY}`, 'User-Agent': 'node' });
    await client.callTool({ name: 'whoami', arguments: {} });
    expect(api.calls[0]?.headers.get('x-request-id')).toMatch(/^mcp-h-unknown-/);
    await client.close();
  });

  it('accepts the key as X-API-Key, for gateways that keep Authorization', async () => {
    const { client, api } = await connect({ 'X-API-Key': LIVE_KEY });
    expect((await client.callTool({ name: 'whoami', arguments: {} })).isError).toBeFalsy();
    expect(api.calls[0]?.headers.get('authorization')).toBe(`Bearer ${LIVE_KEY}`);
    await client.close();
  });
});

describe('a 2025 client with raw JSON-RPC', () => {
  const remote = createRemoteHandler({ allowedHosts: ['mcp.submitator.com'], fetch: upstream().fetch });
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    remote(
      new Request(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify(body),
      }),
    );

  it('without OAuth set up, answers initialize and tools/list without a key', async () => {
    const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } } });
    expect(init.status).toBe(200);
    expect((await message(init)).result.serverInfo.name).toBe('submitator');
    const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { 'mcp-protocol-version': '2025-06-18' });
    expect(list.status).toBe(200);
    expect((await message(list)).result.tools.length).toBeGreaterThan(15);
  });
});

// A stateless 2025 exchange answers as an event stream with one message.
async function message(response: Response): Promise<any> {
  const text = await response.text();
  if (text.trimStart().startsWith('{')) return JSON.parse(text);
  const data = text.split('\n').find((line) => line.startsWith('data:'));
  return JSON.parse((data ?? '').slice(5));
}

// launch_project with a live key, from a client that declares elicitation and
// accepts every question. Who is asked differs by transport and protocol, and
// launch_project's description on each transport says which.
describe('the question before a live launch', () => {
  const PROJECT = 'prj_4QzX1m9Lr2Vb7Nc8Tk3HwP';
  const readiness = { ...example('getProjectReadiness'), ready: true, missing: [] };
  const SIZES: Record<string, number> = { scale: 200, growth: 100, starter: 50 };

  // `left`: the types the agency has 3 launches left of, largest first, and
  // `later`: the same once the first question is answered. The call names no
  // type, so each check is about the largest of them.
  async function launch(transport: 'stdio' | 'http', options: { modern?: boolean; left?: string[]; later?: string[] } = {}) {
    let left = options.left ?? ['scale'];
    const check = () => {
      const launch_type = left[0]!;
      return { ...readiness, directories: { ...readiness.directories, limit: SIZES[launch_type] }, cost: { launches: 1, launch_type, available: 3 } };
    };
    const by_type = () => Object.entries(SIZES).map(([launch_type, directories]) => ({ launch_type, directories, available: left.includes(launch_type) ? 3 : 0 }));
    const api = fakeFetch([
      { method: 'GET', path: /\/account$/, respond: () => json({ ...example('getAccount', '200', 'two_launch_types'), launches: { by_type: by_type() } }) },
      { method: 'GET', path: /\/projects\/prj_[^/]+$/, respond: () => json({ ...example('getProject'), id: PROJECT }) },
      { method: 'GET', path: /\/readiness$/, respond: () => json(check()) },
      { method: 'POST', path: /\/launch$/, respond: () => json(example('launchProject'), 202) },
    ]);
    const client = new Client(
      { name: 'Claude Code', version: '9.9.9' },
      { capabilities: { elicitation: {} }, ...(options.modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {}) },
    );
    const asked: string[] = [];
    client.setRequestHandler('elicitation/create', async (request) => {
      asked.push(request.params.message);
      left = options.later ?? left;
      return { action: 'accept', content: { confirm: true } };
    });
    if (transport === 'stdio') {
      const server = createServer({ transport, key: parseKey(LIVE_KEY), apiUrl: 'https://api.submitator.com/v1', fetch: api.fetch });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await server.connect(serverSide);
      await client.connect(clientSide);
    } else {
      const remote = createRemoteHandler({ allowedHosts: ['mcp.submitator.com'], fetch: api.fetch });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(ENDPOINT), {
          fetch: (url, init) => remote(new Request(url, init)),
          requestInit: { headers: { Authorization: `Bearer ${LIVE_KEY}` } },
        }),
      );
    }
    const description = (await client.listTools()).tools.find((tool) => tool.name === 'launch_project')?.description ?? '';
    const result = await client.callTool({
      name: 'launch_project',
      arguments: { project_id: PROJECT, confirm_selected: readiness.directories.selected },
    });
    const version = client.getNegotiatedProtocolVersion();
    await client.close();
    const posts = api.calls.filter((call) => call.method === 'POST');
    return { result, asked, version, description, launches: posts.length, sent: await posts[0]?.json() };
  }

  it('over HTTP, asks a 2026-07-28 client once, then launches', async () => {
    const run = await launch('http', { modern: true });
    expect(run.version).toBe('2026-07-28');
    expect(run.asked).toHaveLength(1);
    expect(run.asked[0]).toMatch(/spends one of your 3 launches/);
    expect(run.launches).toBe(1);
    expect(run.sent).toEqual({ launch_type: 'scale' });
    expect(run.description).toContain('a client on MCP protocol 2026-07-28 that supports elicitation also gets a question to confirm');
  });

  // The agency bought its first larger launches while the question was open.
  it('over HTTP, launches nothing when the call would now spend another type than the one agreed to', async () => {
    const run = await launch('http', { modern: true, left: ['growth'], later: ['scale', 'growth'] });
    expect(run.asked).toHaveLength(1);
    expect(run.asked[0]).toContain('100 directories (growth)');
    expect(run.result.isError).toBe(true);
    expect(JSON.stringify(run.result.content)).toContain('launch_type is missing');
    expect(run.launches).toBe(0);
  });

  // Somebody also spent the last of the type agreed to: the other one is all there is.
  it('over HTTP, asks again when only launches of another type than the one agreed to are left', async () => {
    const run = await launch('http', { modern: true, left: ['growth'], later: ['scale'] });
    expect(run.asked).toHaveLength(2);
    expect(run.asked[0]).toContain('100 directories (growth)');
    expect(run.asked[1]).toContain('200 directories (scale)');
    expect(run.launches).toBe(1);
    expect(run.sent).toEqual({ launch_type: 'scale' });
  });

  // One request to the end: what was bought meanwhile does not change it.
  it('on stdio, launches the type it asked about, whatever was bought while the question was open', async () => {
    const run = await launch('stdio', { left: ['growth'], later: ['scale', 'growth'] });
    expect(run.asked).toHaveLength(1);
    expect(run.asked[0]).toContain('100 directories (growth)');
    expect(run.launches).toBe(1);
    expect(run.sent).toEqual({ launch_type: 'growth' });
  });

  it('over HTTP, never asks a 2025 client, since no session keeps what it declared, and says so', async () => {
    const run = await launch('http');
    expect(run.version).not.toBe('2026-07-28');
    expect(run.asked).toEqual([]);
    // Only confirm_selected and the client's own approval stand in the way.
    expect(run.result.isError).toBeFalsy();
    expect(run.launches).toBe(1);
    expect(run.description).toContain('a client on an earlier protocol version is not asked');
  });

  it('on stdio, asks a 2025 client that declared elicitation, as its description says', async () => {
    const run = await launch('stdio');
    expect(run.version).not.toBe('2026-07-28');
    expect(run.asked).toHaveLength(1);
    expect(run.launches).toBe(1);
    expect(run.description).toContain('clients that can ask their user (MCP elicitation) also get a question to confirm');
    expect(run.description).not.toContain('earlier protocol version');
  });
});

describe('remote guards', () => {
  const remote = createRemoteHandler({ allowedHosts: ['mcp.submitator.com'] });

  it('serves only its own host', async () => {
    expect((await remote(new Request('https://evil.example/mcp', { method: 'POST' }))).status).toBe(421);
  });

  it('refuses requests from web pages', async () => {
    const response = await remote(new Request(ENDPOINT, { method: 'POST', headers: { origin: 'https://evil.example' } }));
    expect(response.status).toBe(403);
  });

  it('knows only /mcp (and /api/mcp, the path behind the rewrite)', async () => {
    expect((await remote(new Request('https://mcp.submitator.com/'))).status).toBe(404);
    expect((await remote(new Request('https://mcp.submitator.com/health'))).status).toBe(404);
  });

  it('refuses a JSON-RPC batch, which would multiply API calls', async () => {
    const one = { jsonrpc: '2.0', method: 'tools/call', params: { name: 'whoami', arguments: {} } };
    const batch = Array.from({ length: 100 }, (_, index) => ({ ...one, id: index }));
    const response = await remote(
      new Request(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${TEST_KEY}` },
        body: JSON.stringify(batch),
      }),
    );
    expect(response.status).toBe(400);
  });

  it('refuses a body over 256 KB', async () => {
    const response = await remote(
      new Request(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(300 * 1024) }),
    );
    expect(response.status).toBe(413);
  });

  it('keeps no sessions: GET on /mcp is not allowed', async () => {
    expect((await remote(new Request(ENDPOINT, { method: 'GET', headers: { accept: 'text/event-stream' } }))).status).toBe(405);
  });
});
