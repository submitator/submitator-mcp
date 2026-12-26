// The agency server's surface, frozen: everything a client reads before it
// calls a tool, on each transport and protocol version, with a live key, a test
// key and an access token that carries one, and on stdio with no key too: the
// remote server lists nothing before a sign-in. Registries and directories hold
// these texts, so a change to them is a decision of its own and never a side
// effect. After such a decision, write the fixture again and read its diff:
//
//   FREEZE_AGENCY_SURFACE=1 npx vitest run test/agency-surface.test.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { describe, expect, it } from 'vitest';
import { DEFAULT_API_URL } from '../src/config.js';
import { createRemoteHandler } from '../src/http.js';
import { parseKey } from '../src/key.js';
import { createServer } from '../src/server.js';
import { LIVE_KEY, TEST_KEY } from './helpers.js';
import { accessToken, NOW, ring } from './tokens.js';

const FIXTURE = new URL('./fixtures/agency-surface.json', import.meta.url);

type Json = Record<string, any>;

// What several sessions share is kept once; `share` fails when they differ.
interface Surface {
  // Raw results by protocol version and method, tool definitions left out.
  answers: Json;
  // Tool definitions by transport and name.
  tools: { http: Json; stdio: Json };
  // The names each session lists, in order.
  listed: Json;
}

const VERSIONS = ['2025-11-25', '2026-07-28'] as const;
const CREDENTIALS = {
  http: {
    'live key': LIVE_KEY,
    'test key': TEST_KEY,
    'token with a live key': accessToken({ key: LIVE_KEY }),
    'token with a test key': accessToken({ key: TEST_KEY }),
  },
  stdio: { 'no key': undefined, 'live key': LIVE_KEY, 'test key': TEST_KEY },
};
const PROMPTS: Array<{ name: string; arguments: Record<string, string> }> = [
  { name: 'launch_client_project', arguments: { url: 'https://acme.example', contact_email: 'hello@acme.example' } },
  { name: 'client_progress_update', arguments: { project_id: 'prj_4QzX1m9Lr2Vb7Nc8Tk3HwP' } },
];

function share(store: Json, name: string, value: unknown): void {
  if (name in store && JSON.stringify(store[name]) !== JSON.stringify(value)) throw new Error(`${name} differs between sessions`);
  store[name] = value;
}

// The results a session gets, as they go over the wire: opening, tools/list,
// prompts/list, then each prompt.
async function results(transport: 'http' | 'stdio', version: string, credential: string | undefined): Promise<any[]> {
  const seen: any[] = [];
  const client = new Client(
    { name: 'vitest', version: '1.0.0' },
    version === '2026-07-28' ? { versionNegotiation: { mode: { pin: version } } } : {},
  );
  if (transport === 'http') {
    const remote = createRemoteHandler({ allowedHosts: ['mcp.submitator.com'], oauth: ring, now: () => NOW });
    await client.connect(
      new StreamableHTTPClientTransport(new URL('https://mcp.submitator.com/mcp'), {
        fetch: async (url, init) => {
          const response = await remote(new Request(url, init));
          // A 2025 answer is an event stream of one message.
          const text = (await response.clone().text()).replace(/^event: message\ndata: /, '');
          const message = text ? JSON.parse(text) : {};
          if (message.result) seen.push(message.result);
          return response;
        },
        requestInit: { headers: credential ? { Authorization: `Bearer ${credential}` } : {} },
      }),
    );
  } else {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const send = serverSide.send.bind(serverSide);
    serverSide.send = async (message, options) => {
      if ('result' in message) seen.push(message.result);
      await send(message, options);
    };
    serveStdio(() => createServer({ transport, key: parseKey(credential), apiUrl: DEFAULT_API_URL }), { transport: serverSide });
    await client.connect(clientSide);
  }
  await client.listTools();
  await client.listPrompts();
  for (const prompt of PROMPTS) await client.getPrompt(prompt);
  await client.close();
  return seen;
}

async function agencySurface(): Promise<Surface> {
  const surface: Surface = { answers: {}, tools: { http: {}, stdio: {} }, listed: {} };
  for (const transport of ['http', 'stdio'] as const) {
    for (const version of VERSIONS) {
      for (const [name, credential] of Object.entries(CREDENTIALS[transport])) {
        const [opening, { tools, ...list }, prompts, ...texts] = await results(transport, version, credential);
        share(surface.answers, `${version} opening`, opening);
        share(surface.answers, `${version} tools/list`, list);
        share(surface.answers, `${version} prompts/list`, prompts);
        PROMPTS.forEach((prompt, index) => share(surface.answers, `${version} prompts/get ${prompt.name}`, texts[index]));
        for (const tool of tools) share(surface.tools[transport], tool.name, tool);
        share(surface.listed, `${transport}, ${name}`, tools.map((tool: { name: string }) => tool.name));
      }
    }
  }
  return surface;
}

describe('the agency surface', () => {
  it('is byte for byte what the fixture holds, the version number aside', async () => {
    const text = `${JSON.stringify(await agencySurface(), (key, value) => (key === 'version' ? undefined : value), 2)}\n`;
    if (process.env.FREEZE_AGENCY_SURFACE === '1') writeFileSync(FIXTURE, text);
    expect(text).toBe(readFileSync(FIXTURE, 'utf8'));
  });
});
