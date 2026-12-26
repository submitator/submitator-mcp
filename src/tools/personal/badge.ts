import * as z from 'zod';
import { success } from '../../result.js';
import { projectId } from '../schemas.js';
import { failure } from './result.js';
import type { Badge } from './shapes.js';
import { definePersonalTool } from './types.js';
import { badgeView } from './views.js';

export const getBadge = definePersonalTool({
  name: 'get_badge',
  title: 'Get the badge install steps',
  description:
    "The badge some directories require on the project's site: whether it is verified, how many listings wait for a badge, install steps for any stack written for a coding assistant (install_prompt), and a command that checks the page. It has to stay there: directories check for it, and some links are dofollow only while it does.",
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  input: z.object({ project_id: projectId }),
  async run(args, { api }) {
    const result = await api.request<{ badge: Badge }>({ method: 'GET', path: `/projects/${args.project_id}/badge` });
    if (!result.ok) return failure(result.error);
    return success({ badge: badgeView(result.data.badge) });
  },
});

export const verifyBadge = definePersonalTool({
  name: 'verify_badge',
  title: 'Check the badge on the site',
  description:
    "Checks the project's site for the badge now. The listings that stopped for a badge are checked again too (the re-attempt their notes ask for), each for its own directory's badge, and those whose badge is there go out again with the credit they already hold (listings_restarted). listings_waiting still miss their badge, and listings_rechecking are being checked now. Each project gets one check a minute and up to 10 an hour.",
  // A second check of the same page changes nothing more.
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  input: z.object({ project_id: projectId }),
  async run(args, { api }) {
    const result = await api.request<{ badge: Badge }>({ method: 'POST', path: `/projects/${args.project_id}/badge/verify` });
    if (!result.ok) return failure(result.error);
    return success({ badge: badgeView(result.data.badge) });
  },
});
