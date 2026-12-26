// The server for a person who signed in with their own Submitator account:
// their own tools and instructions, no prompts. Remote HTTP only, and only with
// an access token (http.ts), so there is no key to be missing or malformed.
import { McpServer } from '@modelcontextprotocol/server';
import { ApiClient } from './client.js';
import { PERSONAL_API_URL } from './config.js';
import { PERSONAL_INSTRUCTIONS } from './instructions.personal.js';
import { registerPersonalTools } from './tools/personal/index.js';
import { VERSION } from './version.js';

export interface PersonalSetup {
  secret: string;
  // The tool the request calls, when it calls one.
  calledTool?: string | undefined;
  fetch?: typeof fetch;
  // As in ServerSetup: the app's name from its User-Agent.
  clientHint?: string;
  onError?: (error: unknown) => void;
}

export function createPersonalServer(setup: PersonalSetup): McpServer {
  const server = new McpServer(
    { name: 'submitator', title: 'Submitator', version: VERSION },
    { instructions: PERSONAL_INSTRUCTIONS, capabilities: { tools: { listChanged: false } } },
  );
  registerPersonalTools(server, {
    api: new ApiClient({
      baseUrl: PERSONAL_API_URL,
      key: setup.secret,
      channel: 'h',
      ...(setup.fetch ? { fetch: setup.fetch } : {}),
    }),
    calledTool: setup.calledTool,
    clientName: () => server.server.getClientVersion()?.name ?? setup.clientHint,
    ...(setup.onError ? { onError: setup.onError } : {}),
  });
  return server;
}
