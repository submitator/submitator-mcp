import { createHash } from 'node:crypto';
import * as z from 'zod';
import type { ApiClient } from '../../client.js';
import { APP_URL } from '../../config.js';
import { compact } from '../../projections.js';
import { refusal, success } from '../../result.js';
import { declined } from '../consent.js';
import { directoryId, projectId } from '../schemas.js';
import type { ToolResult } from '../types.js';
import { failure } from './result.js';
import type { Credits, Directory, ProjectDetails, ProjectDirectories, Submitted } from './shapes.js';
import { definePersonalTool } from './types.js';
import { creditsView, paceView, projectBasics } from './views.js';

// Strict objects: a client can still hold the agency's tool list, where other
// arguments leave directories out. Dropped in silence, they would submit to
// the very directories the person ruled out.
const requestFields = {
  project_id: projectId,
  directories: z
    .union(
      [
        z.literal('auto'),
        z.strictObject({ best: z.number().int().min(1).max(200) }),
        z.strictObject({ include: z.array(directoryId).min(1).max(200) }),
      ],
      { error: 'send "auto", {best: 1 to 200} or {include: [1 to 200 directory ids]}' },
    )
    .describe('"auto" (every suggested directory), {best: n} (the n best of them) or {include: [ids]} (exactly these)'),
};

type Selection = z.infer<typeof requestFields.directories>;

// What a request comes to. `why` is a sentence the person can act on.
type Plan =
  | { kind: 'failed'; result: ToolResult }
  | { kind: 'blocked'; project: ProjectDetails; alreadyListed: number; why: string }
  | { kind: 'nothing_new'; project: ProjectDetails; alreadyListed: number; why: string; credits: Credits }
  // fresh: the directories that are not on the project yet, in the list's order.
  | { kind: 'ready'; project: ProjectDetails; alreadyListed: number; fresh: Directory[]; credits: Credits; code: string; short: string };

// Worked out from a list read now: for preview_launch to show, and again for
// add_directories to hold the call against.
async function plan(api: ApiClient, request: { project_id: string; directories: Selection }): Promise<Plan> {
  const path = `/projects/${request.project_id}`;
  const [details, choices] = await Promise.all([
    api.request<{ project: ProjectDetails }>({ method: 'GET', path }),
    api.request<ProjectDirectories>({ method: 'GET', path: `${path}/directories` }),
  ]);
  if (!details.ok) return { kind: 'failed', result: failure(details.error) };
  if (!choices.ok) return { kind: 'failed', result: failure(choices.error) };

  const project = details.data.project;
  const { credits, locks } = choices.data;
  const { rows, unknown } = select(choices.data, request.directories);
  const open = choices.data.directories.filter((row) => row.state === 'open').length;
  const fresh = rows.filter((row) => row.state === 'suggested' || row.state === 'open');
  const listed = rows.filter((row) => row.state === 'listed');
  const locked = rows.filter((row) => !fresh.includes(row) && !listed.includes(row));
  const about = { project, alreadyListed: listed.length };

  if (unknown.length > 0) {
    return { kind: 'blocked', ...about, why: `Not in this project's directory list: ${unknown.join(', ')}. project_directories has the ids.` };
  }
  if (locked.length > 0) return { kind: 'blocked', ...about, why: `Locked for this project:\n${whyLocked(locked, locks)}` };
  // The API refuses it as well, and a dry run has to say so before.
  if (project.status === 'archived') return { kind: 'blocked', ...about, why: 'This project is archived, so nothing is submitted for it.' };
  if (!credits) {
    const why = step(project, 'choose_plan') ?? step(project, 'activate_plan') ?? `This project has no active plan. Plans are on ${APP_URL}.`;
    return { kind: 'blocked', ...about, why };
  }
  if (fresh.length === 0) return { kind: 'nothing_new', ...about, credits, why: whyNothingNew(request.directories, credits, open) };
  if (!credits.unlimited && fresh.length > credits.free) {
    const why = `This takes ${count(fresh.length, 'credit', 'credits')}, and the project has ${credits.free} free. More credits are on ${APP_URL}/backlinks.`;
    return { kind: 'blocked', ...about, why };
  }
  const short = shortNote(request.directories, rows.length, choices.data.pick_limit, open);
  return { kind: 'ready', ...about, credits, fresh, code: previewCode(request.project_id, credits, fresh), short };
}

// The rows a request names, and the ids the list does not have.
function select({ directories, pick_limit }: ProjectDirectories, selection: Selection): { rows: Directory[]; unknown: string[] } {
  if (selection === 'auto' || 'best' in selection) {
    const most = selection === 'auto' ? pick_limit : Math.min(selection.best, pick_limit);
    return { rows: directories.filter((row) => row.state === 'suggested').slice(0, most), unknown: [] };
  }
  const wanted = new Set(selection.include);
  const rows = directories.filter((row) => wanted.has(row.id));
  const known = new Set(rows.map((row) => row.id));
  return { rows, unknown: [...wanted].filter((id) => !known.has(id)) };
}

// A fingerprint of the project, the exact set of new directories and whether
// credits are counted, not a secret. The number alone would let {best: 10},
// repeated after a lost answer, submit the next 10, which nobody agreed to.
function previewCode(project: string, credits: Credits, fresh: Directory[]): string {
  const ids = fresh.map((row) => row.id).sort();
  const plan = credits.unlimited ? 'unlimited' : 'credits';
  return createHash('sha256').update([project, plan, ...ids].join('\n')).digest('hex').slice(0, 8);
}

// A line for each sentence, after the names it holds for: many directories can
// be locked for the same reason.
function whyLocked(locked: Directory[], locks: Record<string, string>): string {
  const names = new Map<string, string[]>();
  for (const row of locked) {
    const why = (row.locked_by ?? [row.state]).map((reason) => locks[reason] ?? reason).join(' ');
    names.set(why, [...(names.get(why) ?? []), row.name]);
  }
  return [...names].map(([why, those]) => `${those.join(', ')}: ${why}`).join('\n');
}

function whyNothingNew(selection: Selection, credits: Credits, open: number): string {
  if (selection !== 'auto' && 'include' in selection) return 'Every directory in this request is taken: picked before, or marked in the project as already submitted. list_listings has the picked ones with their status. A rejected one can go out again only with RERUN on the results page.';
  if (!credits.unlimited && credits.free === 0) {
    return `The project has no free credits left: of ${credits.total}, ${credits.used} are used and ${credits.held} held by directories already picked. More credits are on ${APP_URL}/backlinks.`;
  }
  return `No directory is suggested for this project now, and ${count(open, 'is', 'are')} open. project_directories has the open and locked ones, and include takes the ids of open ones.`;
}

// Fewer than asked for can be suggested: a directory that is open and not among
// the best is still there to name. "auto" says so only where that would help.
function shortNote(selection: Selection, found: number, most: number, open: number): string {
  if (selection !== 'auto' && 'include' in selection) return '';
  const asked = selection === 'auto' ? most : Math.min(selection.best, most);
  if (found >= asked || (selection === 'auto' && open === 0)) return '';
  const others = open > 0 ? ` ${count(open, 'more is', 'more are')} open: project_directories has them, and include takes their ids.` : '';
  return ` Only ${count(found, 'is', 'are')} suggested now.${others}`;
}

// What waits for the person, in the site's own words, with the link.
function step(project: ProjectDetails, code: string): string | undefined {
  const need = project.needs_from_you.find((item) => item.code === code);
  return need && `${need.message} ${need.url}`;
}

function count(many: number, one: string, more: string): string {
  return `${many} ${many === 1 ? one : more}`;
}

const waitForDr = (fresh: Directory[]) => fresh.filter((row) => row.waits_for_dr).length;

// Said before the person agrees: what these picks wait for, sometimes for months,
// and what they lose, which nobody can change once they are sent.
function beforeNote(project: ProjectDetails, fresh: Directory[]): string {
  const later = waitForDr(fresh);
  return [
    step(project, 'resume'),
    step(project, 'add_images'),
    later > 0 && `${later} would go out later, once the project's Domain Rating is high enough.`,
    project.badge !== 'verified' && nofollowNote(fresh.filter((row) => row.backlink_condition === 'badge').length),
  ]
    .filter(Boolean)
    .map((line) => ` ${line}`)
    .join('');
}

// The picker's own warning on the site.
function nofollowNote(many: number): string {
  if (many === 0) return '';
  const [link, their, they] = many === 1 ? ['links', 'its', 'it goes'] : ['link', 'their', 'they go'];
  return `${many} of them ${link} dofollow only while ${their} badge is on the site. The badge isn't verified yet, so ${they} out nofollow.`;
}

// How many directories a preview names; the rest is counted.
const SHOWN = 50;

export const previewLaunch = definePersonalTool({
  name: 'preview_launch',
  title: 'Preview a submission',
  description:
    'Free dry run of add_directories with the same arguments: how many new directories it would submit to, the credits it takes and leaves, how many are on the project already and how many wait for a higher Domain Rating, or what blocks it. add_directories requires its would_submit as confirm_selected, and its preview_code.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  input: z.strictObject(requestFields),
  async run(args, { api }) {
    const outcome = await plan(api, args);
    if (outcome.kind === 'failed') return outcome.result;
    const project = projectBasics(outcome.project);
    const already_listed = outcome.alreadyListed || undefined;
    if (outcome.kind !== 'ready') return success({ project, blocked: outcome.why, already_listed });

    const { credits, fresh, code, short } = outcome;
    const selected = fresh.length;
    const cost = credits.unlimited ? 'no credits counted (All Directories)' : `${selected} of ${credits.free} free credits`;
    return success({
      project,
      would_submit: selected,
      preview_code: code,
      credits: credits.unlimited ? { unlimited: true } : { takes: selected, free: credits.free, left: credits.free - selected },
      already_listed,
      waits_for_dr: waitForDr(fresh) || undefined,
      directories: fresh.slice(0, SHOWN).map((row) => compact({ id: row.id, name: row.name, dr: row.domain_rating, backlink: row.backlink, backlink_condition: row.backlink_condition })),
      more: selected > SHOWN ? selected - SHOWN : undefined,
      next: `Show the user: ${count(selected, 'directory', 'directories')} for ${project.name} (${project.url}), ${cost}.${short}${beforeNote(outcome.project, fresh)} If they agree, call add_directories with the same arguments, confirm_selected: ${selected} and preview_code: "${code}".`,
    });
  },
});

const MISMATCH =
  'Nothing submitted. confirm_selected or preview_code does not match what this request would submit now. Either the list changed, or an earlier call went through and its answer got lost: list_listings shows what is on the project. Call preview_launch with the same arguments, show the user the numbers, and call again only with what they agree to.';

export const addDirectories = definePersonalTool({
  name: 'add_directories',
  title: 'Submit to directories',
  description:
    "Submits a project to web directories. Each new directory takes one credit of the project's plan (a rejected one gives it back), and a submission cannot be withdrawn. Refuses unless confirm_selected and preview_code are the ones preview_launch returned for the same arguments. In the answer, started ones are queued or pending in list_listings until they are sent, and waiting is the rest of the project's queue. A client on MCP protocol 2026-07-28 that supports elicitation also gets a question to confirm, and the answer does not pass through the model. This remote server keeps no session, so a client on an earlier protocol version is not asked.",
  // It submits to third-party directories and spends credits, and no call takes
  // a submission back. The same arguments again submit nothing more.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  input: z.strictObject({
    ...requestFields,
    confirm_selected: z.number().int().min(0).describe('would_submit from preview_launch, the number the user agreed to'),
    preview_code: z.string().max(40).describe('preview_code from the same preview'),
  }),
  async run(args, { api, confirm }) {
    const outcome = await plan(api, args);
    if (outcome.kind === 'failed') return outcome.result;
    if (outcome.kind === 'blocked') return refusal(`Nothing submitted. ${outcome.why}`);
    const project = projectBasics(outcome.project);
    // Not an error: it is what a repeated call finds.
    if (outcome.kind === 'nothing_new') {
      // "auto" can take every credit. Repeated after a lost answer, it would
      // only read that there are none left and more to buy.
      const earlier = args.confirm_selected > 0 && outcome.alreadyListed === 0;
      return success({
        project,
        added: 0,
        already_listed: outcome.alreadyListed || undefined,
        credits: creditsView(outcome.credits),
        note: `${outcome.why} Nothing was sent.${earlier ? ' An earlier call may have gone through: list_listings shows what is on the project.' : ''}`,
      });
    }

    const { credits, fresh, code } = outcome;
    if (args.confirm_selected !== fresh.length || args.preview_code !== code) return refusal(MISMATCH);

    const cost = credits.unlimited
      ? 'This project is on All Directories, so no credits are counted.'
      : `This takes ${fresh.length} of your ${credits.free} free credits.`;
    const consent = await confirm(
      `add_${args.project_id}_${code}`,
      `Submit ${project.name} (${project.url}) to ${count(fresh.length, 'directory', 'directories')}? ${cost}${beforeNote(outcome.project, fresh)}`,
    );
    if (consent.kind === 'ask') return consent.result;
    if (consent.kind === 'declined') return declined();

    // The ids the person agreed to, so the API has nothing left to choose.
    const result = await api
      .request<Submitted>({
        method: 'POST',
        path: `/projects/${args.project_id}/submissions`,
        json: { directory_ids: fresh.map((row) => row.id), confirm_count: fresh.length },
      })
      // The client throws when an answer breaks off half-way.
      .catch(() => ({
        ok: false as const,
        error: { status: 0, code: 'network_error', message: 'The connection broke off before the answer was complete.' },
      }));
    if (!result.ok) {
      // Only a 4xx says that nothing went out. After anything else, a 2xx that
      // cannot be read included, nobody knows, and a write is not repeated here
      // to find out.
      const refused = result.error.status >= 400 && result.error.status < 500;
      return failure(result.error, refused ? undefined : 'list_listings shows whether the directories were added.');
    }
    const submitted = result.data;
    return success({
      project,
      added: submitted.added,
      // The API's own count has those a faster call added since the list was read.
      already_listed: outcome.alreadyListed + submitted.already_listed || undefined,
      started: submitted.started,
      waiting: submitted.waiting,
      waiting_for_dr: submitted.waiting_for_dr,
      limit_reached: submitted.limit_reached,
      paused: submitted.paused,
      pace: paceView(submitted.pace),
      credits: creditsView(submitted.credits),
      // Added is not sent while one of these waits for the person.
      next: [
        step(outcome.project, 'resume'),
        step(outcome.project, 'add_images'),
        'get_project has the progress counts, list_listings has each listing with its status.',
      ]
        .filter(Boolean)
        .join('\n'),
    });
  },
});
