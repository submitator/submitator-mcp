import * as z from 'zod';
import { success } from '../../result.js';
import { projectId } from '../schemas.js';
import { pageFields, pageOf } from './page.js';
import { failure } from './result.js';
import type { ProjectListings } from './shapes.js';
import { definePersonalTool } from './types.js';
import { countsView, listingRow } from './views.js';

// The words of the statuses are the site's. People ask what is live, and the
// agency's list, which a client can still hold, has both of these.
const SITE_WORDS = new Map([
  ['live', 'confirmed'],
  ['not accepted', 'rejected'],
]);

const words = (status: string) => status.trim().toLowerCase().replaceAll('_', ' ');

export const listListings = definePersonalTool({
  name: 'list_listings',
  title: "List a project's listings",
  description:
    "A project's listings, one per directory, highest Domain Rating first, with the site's own status words: confirmed is live and checked; submitted is sent and waits for the directory, which can take weeks; queued and pending go out by themselves, most within a week, later with a daily limit (pace in get_project). backlink is dofollow or nofollow, absent while not known. live_url is the checked link of a confirmed listing; result_url is where a submitted one ended, not a checked listing; proof_url is what proves it, a screenshot or a page, where there is no link. The counts cover every status.",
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
    const asked = words(args.status ?? '');
    const status = SITE_WORDS.get(asked) ?? asked;
    const name = args.q?.toLowerCase();
    const ofStatus = listings.filter((listing) => !status || words(listing.status) === status);
    const matching = ofStatus.filter((listing) => name === undefined || listing.directory.toLowerCase().includes(name));
    const { rows, next_offset } = pageOf(matching, args, listingRow);
    // An empty page alone would read as "nothing is live".
    const note = !listings.length
      ? 'This project has no listings yet.'
      : ofStatus.length
        ? undefined
        : `No listing of this project is "${status}". There are: ${Object.keys(countsView(counts)).join(', ')}.`;
    return success({ project, counts: countsView(counts), listings: rows, next_offset, note });
  },
});
