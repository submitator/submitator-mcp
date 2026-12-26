import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import type { ApiClient } from '../../client.js';
import { refusal } from '../../result.js';
import { confirmer } from '../consent.js';
import { clientNameOf, TOOLS } from '../index.js';
import { whoami } from './account.js';
import { getBadge, verifyBadge } from './badge.js';
import { projectDirectories } from './directories.js';
import { addDirectories, previewLaunch } from './launch.js';
import { getProject, listProjects } from './projects.js';
import { listListings } from './tracking.js';
import type { PersonalToolSpec } from './types.js';

// The order is the order of tools/list. A tool has the name of the agency's
// tool that does the same.
export const PERSONAL_TOOLS: readonly PersonalToolSpec[] = [
  whoami,
  listProjects,
  getProject,
  projectDirectories,
  previewLaunch,
  addDirectories,
  listListings,
  getBadge,
  verifyBadge,
];

export interface PersonalDeps {
  api: ApiClient;
  // The tool the request calls, when it calls one.
  calledTool?: string | undefined;
  clientName?: () => string | undefined;
  onError?: (error: unknown) => void;
}

export function registerPersonalTools(server: McpServer, deps: PersonalDeps): void {
  for (const tool of PERSONAL_TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: { title: tool.title, ...tool.annotations },
      },
      async (args: Record<string, unknown>, ctx: ServerContext) => {
        // The host stops a call at 60 s, so the API calls of one tool call
        // share 50 s, retries included, as in ../index.ts.
        const api = deps.api.forClient(clientNameOf(ctx) ?? deps.clientName?.()).within(50_000);
        try {
          return await tool.run(args, { api, confirm: confirmer(server, ctx) });
        } catch (error) {
          // Never echo the error: it is not ours to show and may carry a URL.
          deps.onError?.(error);
          return refusal(`${tool.name} failed inside the MCP server. Try again; if it repeats, report it with the time of the call.`);
        }
      },
    );
  }

  // A client can hold the agency's tool list for hours after a person signed
  // in with their own account. A call from that list gets an answer instead of
  // "not found": a tool that exists only on the server built for this one
  // request, so tools/list never has it, and without an input schema, so it
  // answers before any argument is checked.
  const called = TOOLS.find((tool) => tool.name === deps.calledTool)?.name;
  if (called && !PERSONAL_TOOLS.some((tool) => tool.name === called)) {
    const names = PERSONAL_TOOLS.map((tool) => tool.name).join(', ');
    const answer =
      `${called} works for agency accounts only. This is a personal account: ${names}. ` +
      'If the app lists other tools, it read them before this sign-in: refresh its tool list and start a new chat.';
    server.registerTool(called, {}, () => refusal(answer));
  }
}
