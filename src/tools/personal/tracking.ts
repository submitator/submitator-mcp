import * as z from 'zod';
import { success } from '../../result.js';
import { projectId } from '../schemas.js';
import { pageFields, pageOf } from './page.js';
import { failure } from './result.js';
import type { ProjectListings } from './shapes.js';
import { definePersonalTool } from './types.js';
import { countsView, listingRow } from './views.js';

export const listListings = definePersonalTool({
  name: 'list_listings',
  title: "List a project's listings",
  description:
    "A project's listings, one per directory, highest Domain Rating first, with the site's own status words: confirmed is live and checked, submitted is sent and waits for the directory. live_url is the checked link of a confirmed listing; result_url is where a submitted one ended, not a checked listing; proof_url is what proves it, a screenshot or a page, where there is no link. The counts cover every status.",
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  // Strict, as in launch.ts: in the agency's list this tool also takes
  // directory and listing_id, for one listing. Dropped in silence, they would
  // bring a page of others.
  input: z.strictObject({
    project_id: projectId,
    status: z.string().max(40).optional().describe('A status from counts, such as confirmed, submitted, queued or rejected'),
    q: z.string().min(2).max(100).optional().describe('Part of the directory name'),
    ...pageFields,
  }),
  async run(args, { api }) {
    const result = await api.request<ProjectListings>({ method: 'GET', path: `/projects/${args.project_id}/listings` });
    if (!result.ok) return failure(result.error);
    const { project, counts, listings } = result.data;
    // An unknown status finds nothing, and the counts show the ones there are.
    const status = args.status?.trim().toLowerCase();
    const name = args.q?.toLowerCase();
    const matching = listings.filter(
      (listing) =>
        (!status || listing.status.toLowerCase() === status) &&
        (name === undefined || listing.directory.toLowerCase().includes(name)),
    );
    const { rows, next_offset } = pageOf(matching, args, listingRow);
    return success({ project, counts: countsView(counts), listings: rows, next_offset });
  },
});
