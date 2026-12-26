import * as z from 'zod';
import { success } from '../../result.js';
import { failure } from './result.js';
import type { Account } from './shapes.js';
import { definePersonalTool } from './types.js';
import { accountView } from './views.js';

export const whoami = definePersonalTool({
  name: 'whoami',
  title: 'Check the connection',
  description:
    'Shows what this connection may do (full access or read only), the app it was made from and when, how many projects the person has, the credits free across them, how many of the projects are on All Directories (unlimited_projects), and paid plans no project uses yet (unused_plans).',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  input: z.object({}),
  async run(_args, { api }) {
    const result = await api.request<Account>({ method: 'GET', path: '/account' });
    if (!result.ok) return failure(result.error);
    return success(accountView(result.data));
  },
});
