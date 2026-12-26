import * as z from 'zod';
import { success } from '../../result.js';
import { projectId } from '../schemas.js';
import { pageFields, pageOf } from './page.js';
import { failure } from './result.js';
import type { ProjectDirectories } from './shapes.js';
import { definePersonalTool } from './types.js';
import { creditsView, directoryRow } from './views.js';

const STATES = ['suggested', 'open', 'locked', 'listed'] as const;

export const projectDirectories = definePersonalTool({
  name: 'project_directories',
  title: "A project's directory choices",
  description:
    "Every directory as seen by one project: suggested (the automatic pick, best first), open, locked (locks says why) or listed (picked before, even if rejected since, or marked as already submitted). Shows suggested, open and locked by default, and listed too with q; the counts cover all. With backlink_condition badge the link is dofollow only while that directory's badge is on the site. A directory with waits_for_dr can be picked, holds its credit and goes out once the project's Domain Rating reaches min_project_dr.",
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  input: z.object({
    project_id: projectId,
    states: z.array(z.enum(STATES)).min(1).optional().describe('Which states to list; suggested, open and locked by default, and listed too with q'),
    q: z.string().min(2).max(100).optional().describe('Part of the name'),
    min_dr: z.number().int().min(0).max(100).optional().describe('Lowest Domain Rating'),
    ...pageFields,
  }),
  async run(args, { api }) {
    const result = await api.request<ProjectDirectories>({ method: 'GET', path: `/projects/${args.project_id}/directories` });
    if (!result.ok) return failure(result.error);
    const { project, domain_rating, credits, pick_limit, locks, directories } = result.data;

    // Every state has its number: one left out would read as unknown.
    const counts: Record<string, number> = Object.fromEntries(STATES.map((state) => [state, 0]));
    for (const directory of directories) counts[directory.state] = (counts[directory.state] ?? 0) + 1;

    const name = args.q?.toLowerCase();
    // Asked for by name, a listed one is the answer too: "it is there already".
    const states = new Set<string>(args.states ?? (name === undefined ? ['suggested', 'open', 'locked'] : STATES));
    const lowest = args.min_dr ?? 0;
    const matching = directories.filter(
      (directory) =>
        states.has(directory.state) &&
        (directory.domain_rating ?? 0) >= lowest &&
        (name === undefined || directory.name.toLowerCase().includes(name)),
    );
    const { rows, next_offset } = pageOf(matching, args, directoryRow);
    // The sentences for the reasons on this page, not for the whole list.
    const reasons = new Set(rows.flatMap((row) => row.locked_by ?? []));
    return success({
      project,
      dr: domain_rating,
      credits: creditsView(credits),
      // How many can be suggested at once: the free credits, 200 at most.
      pick_limit,
      counts,
      directories: rows,
      locks: reasons.size > 0 ? Object.fromEntries(Object.entries(locks).filter(([reason]) => reasons.has(reason))) : undefined,
      next_offset,
    });
  },
});
