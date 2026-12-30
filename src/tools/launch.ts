import * as z from 'zod';
import type { ApiClient } from '../client.js';
import { CONSOLE_URL } from '../config.js';
import type { KeyMode } from '../key.js';
import { pick, projectRow, readinessView } from '../projections.js';
import { failure, refusal, success } from '../result.js';
import type { components } from '../v1.js';
import { declined } from './consent.js';
import { directoryId, directorySelection, LARGEST_LAUNCH, launchType, projectId } from './schemas.js';
import { defineTool, type ToolResult, type Transport } from './types.js';

type S = components['schemas'];
type Selection = z.infer<typeof directorySelection>;
type Kind = 'launch' | 'add';

const ALLOWANCE = ['total', 'used', 'reserved', 'available'] as const;

interface Request {
  project_id: string;
  launch_type?: string | undefined;
  directories?: Selection | undefined;
  excluded_directories?: string[] | undefined;
  auto_replace?: boolean | undefined;
}

interface Plan {
  kind: Kind;
  project: S['Project'];
  readiness: S['Readiness'];
  // How many directories this request submits to (with auto_replace, the
  // count it grows to within a day).
  count: number;
  // Why it cannot go ahead, in words the model can act on.
  blocked?: string;
}

const includes = (selection: Selection | undefined): selection is { include: string[] } =>
  typeof selection === 'object' && selection !== null && 'include' in selection;
const excludes = (selection: Selection | undefined): selection is { exclude: string[] } =>
  typeof selection === 'object' && selection !== null && 'exclude' in selection;

const directories = (count: number) => (count === 1 ? 'directory' : 'directories');

// What a launch (or, on a launched project, an add) of this request would
// take, counted the way the API picks: the auto pick is the readiness count;
// any other form is worked out from the project's directory choices. The
// readiness also says which launch type it is about: the one the request
// names, else the API's choice.
async function plan(api: ApiClient, request: Request, mode: KeyMode): Promise<{ ok: true; plan: Plan } | { ok: false; result: ToolResult }> {
  const id = request.project_id;
  const [project, readiness] = await Promise.all([
    api.request<S['Project']>({ method: 'GET', path: `/projects/${id}` }),
    api.request<S['Readiness']>({ method: 'GET', path: `/projects/${id}/readiness`, query: { launch_type: request.launch_type } }),
  ]);
  if (!project.ok) return { ok: false, result: failure(project.error) };
  if (!readiness.ok) return { ok: false, result: failure(readiness.error) };
  const r = readiness.data;
  const kind: Kind = r.cost.launches === 0 ? 'add' : 'launch';

  let count = r.directories.selected;
  const include = includes(request.directories) ? request.directories.include : undefined;
  const plain = (request.directories === undefined || request.directories === 'auto') && request.excluded_directories === undefined;
  if (include && request.auto_replace !== true) {
    count = include.length;
  } else if (!plain || (include && request.auto_replace === true)) {
    const choices = await api.request<S['ProjectDirectories']>({
      method: 'GET',
      path: `/projects/${id}/directories`,
      query: { launch_type: r.cost.launch_type },
    });
    if (!choices.ok) return { ok: false, result: failure(choices.error) };
    const replaced = request.excluded_directories !== undefined;
    const never = new Set(
      replaced
        ? request.excluded_directories
        : choices.data.directories.filter((entry) => entry.state === 'excluded').map((entry) => entry.directory.id),
    );
    const without = new Set(excludes(request.directories) ? request.directories.exclude : []);
    const fitting = choices.data.directories
      .filter((entry) => entry.state === 'suggested' || entry.state === 'open' || (replaced && entry.state === 'excluded'))
      .filter((entry) => entry.directory.kind !== 'article')
      .map((entry) => entry.directory.id)
      .filter((directory) => !never.has(directory) && !without.has(directory));
    if (include) {
      const chosen = new Set(include);
      count = Math.min(choices.data.limit, include.length + fitting.filter((directory) => !chosen.has(directory)).length);
    } else {
      count = Math.min(choices.data.limit, fitting.length);
    }
  }

  const result: Plan = { kind, project: project.data, readiness: r, count };
  const blocked = await blockedBecause(result, include?.length ?? 0, api, mode);
  if (blocked) result.blocked = blocked;
  return { ok: true, plan: result };
}

async function blockedBecause({ kind, readiness: r, count }: Plan, named: number, api: ApiClient, mode: KeyMode): Promise<string | undefined> {
  const { limit } = r.directories;
  if (kind === 'launch') {
    if (r.missing.length > 0) return `Fill these first: ${r.missing.join(', ')} (update_project, set_logo, add_screenshot).`;
    if (r.cost.available === 0) return mode === 'test' ? 'No test launches left: set_test_launches sets more.' : noneLeft(r, api);
  } else if (limit === 0) {
    return 'The project is launched and its free allowance is used up.';
  }
  if (named > limit) {
    return `This list has ${named} directories, more than ${kind === 'launch' ? `a launch${ofSize(r)} covers` : `the free allowance of ${limit}`}.`;
  }
  if (count === 0) return 'No directory fits this request. unlocks and not_matching in the preview say what would change that.';
  return undefined;
}

// The other launch types with launches left. Only for a live key: in test mode
// every row of by_type shows the one shared balance.
async function otherTypesLeft(r: S['Readiness'], api: ApiClient) {
  const account = await api.request<S['Account']>({ method: 'GET', path: '/account' });
  if (!account.ok) return account;
  const rows = account.data.launches.by_type ?? [];
  return { ok: true as const, data: rows.filter((row) => row.available > 0 && row.launch_type !== r.cost.launch_type) };
}

// A launch never spends another type instead, so what is left of the others
// is said here, and the user chooses.
async function noneLeft(r: S['Readiness'], api: ApiClient): Promise<string> {
  const bought = `Launches are bought in the agency console: ${CONSOLE_URL}/billing`;
  if (!r.cost.launch_type) return `No launches left. ${bought}`;
  const none = `No launches of ${r.directories.limit} directories left.`;
  const answer = await otherTypesLeft(r, api);
  if (!answer.ok) return `${none} whoami shows what is left of the other types.`;
  const others = answer.data;
  if (others.length === 0) return `${none} ${bought}`;
  const left = others.map((row) => `${row.available} launch${row.available === 1 ? '' : 'es'} of ${row.directories} directories`).join(' and ');
  const are = others.length === 1 && others[0]?.available === 1 ? 'is' : 'are';
  return `${none} ${left} ${are} left: call preview_launch again with launch_type ${others.map((row) => row.launch_type).join(' or ')}.`;
}

// The size is for people, the name is what launch_type takes. An API that does
// not know types yet returns none, and the texts then name none.
function ofSize(r: S['Readiness']): string {
  return r.cost.launch_type ? ` of ${r.directories.limit} directories (${r.cost.launch_type})` : '';
}

// What the user gives up with a launch below the largest.
function finalSize(r: S['Readiness']): string | undefined {
  const { limit } = r.directories;
  if (!r.cost.launch_type || limit >= LARGEST_LAUNCH) return undefined;
  return `a project launched on ${limit} directories cannot be raised to ${LARGEST_LAUNCH} later`;
}

// The agency's auto-recharge buys more once this launch has taken the last one:
// a charge nobody confirms again, so everything about the launch names it.
function chargeAfter(r: S['Readiness']): string | undefined {
  const { recharge } = r.cost;
  if (!recharge) return undefined;
  const amount = (recharge.amount_cents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: recharge.amount_cents % 100 === 0 ? 0 : 2,
  });
  return `charges the agency's saved card ${amount} for ${recharge.launches} more ${recharge.launches === 1 ? 'launch' : 'launches'}`;
}

function projectBasics(project: S['Project']) {
  return {
    id: project.id,
    name: project.name,
    url: project.url,
    contact_email: project.contact_email ?? undefined,
    status: project.status,
    auto_replace: project.auto_replace,
  };
}

const requestFields = {
  project_id: projectId,
  launch_type: launchType,
  directories: directorySelection.optional(),
  excluded_directories: z
    .array(directoryId)
    .optional()
    .describe("Replaces the project's whole exclusion list for this request; [] clears it. directories: {exclude} leaves some out once instead"),
  auto_replace: z
    .boolean()
    .optional()
    .describe("true: within a day the free allowance fills up to the launch's limit (preview_launch shows it) with fitting directories, replacing declined ones too. include turns it off unless you send true"),
};

export const previewLaunch = defineTool({
  name: 'preview_launch',
  title: 'Preview a launch',
  description:
    'Free dry run of launch_project (or of add_directories on a launched project) with the same arguments: how many directories it would submit to, what is missing, what would unlock more and what it costs, plus the top and median DR of the auto pick. Its would_submit count is the confirm_selected that launch_project or add_directories requires for the same arguments.',
  operations: ['getProjectReadiness', 'getProject', 'listProjectDirectories', 'getAccount'],
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  input: z.object(requestFields),
  async run(args, { api, mode }) {
    const outcome = await plan(api, args, mode);
    if (!outcome.ok) return outcome.result;
    const { kind, project, readiness, count, blocked } = outcome.plan;
    return success({
      project: projectBasics(project),
      readiness: readinessView(readiness),
      allowance: pick(project.allowance, ALLOWANCE),
      for: kind === 'launch' ? 'launch_project' : 'add_directories',
      would_submit: blocked ? undefined : count,
      blocked,
      next: blocked ? undefined : nextStep(outcome.plan, mode),
    });
  },
});

// Names the type even when the request did not: the launch is then of the type the user saw here.
function nextStep({ kind, project, readiness, count }: Plan, mode: KeyMode): string {
  const shown = `Show the user: ${count} ${directories(count)} for ${project.name} (${project.url}), mail to ${project.contact_email ?? 'no contact email yet'}`;
  if (kind === 'add') {
    return `${shown}, no launch spent. If they agree, call add_directories with the same arguments and confirm_selected: ${count}.`;
  }
  const { launch_type, available } = readiness.cost;
  const test = mode === 'test' ? ' test' : '';
  const left = available === 1 ? `the last${test} launch` : `one of the ${available} remaining${test} launches`;
  // Test launches are one balance for every type: there the size is of this
  // launch, never of what is left.
  const spent = mode === 'test' && launch_type ? `${left}, as a launch${ofSize(readiness)}` : `${left}${ofSize(readiness)}`;
  const final = finalSize(readiness);
  const charge = chargeAfter(readiness);
  return `${shown}, ${spent}${final ? `, and that ${final}` : ''}${
    charge ? `. Tell them too: auto-recharge then ${charge}` : ''
  }. If they agree, call launch_project with the same arguments${
    launch_type ? `, launch_type: ${launch_type}` : ''
  } and confirm_selected: ${count}.`;
}

const MISMATCH =
  'Not done: confirm_selected does not match what this request would submit now. Call preview_launch with the same arguments, show the user the numbers, and call again with the count they agreed to.';
const UNNAMED_TYPE =
  'Not launched: launch_type is missing, and launches of more than one type are left. Call again with the launch_type of the preview the user agreed to.';

// Who gets the question of consent.ts. On stdio the connection keeps what the
// client declared at initialize. The remote server builds a new server for
// each request, so only a 2026-07-28 client, which declares its capabilities
// on every request, can be asked there.
function liveQuestion(transport: Transport): string {
  return transport === 'stdio'
    ? 'With a live key, clients that can ask their user (MCP elicitation) also get a question to confirm, and the answer does not pass through the model.'
    : 'With a live key, a client on MCP protocol 2026-07-28 that supports elicitation also gets a question to confirm, and the answer does not pass through the model. This remote server keeps no session, so a client on an earlier protocol version is not asked.';
}

export const launchProject = defineTool({
  name: 'launch_project',
  title: 'Launch a project',
  description: (transport) =>
    `Starts submissions and spends one of the agency's paid launches; with a sbm_test_ key it spends a test launch and submits nothing. Refuses unless confirm_selected equals the directory count preview_launch returns for the same arguments. While launches of more than one type are left, a live launch without launch_type is refused too. ${liveQuestion(transport)}`,
  operations: ['launchProject', 'getProjectReadiness', 'getProject', 'listProjectDirectories', 'getAccount'],
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    ...requestFields,
    confirm_selected: z.number().int().min(0).describe('The directory count from preview_launch that the user agreed to'),
  }),
  async run(args, { api, mode, confirm }) {
    const outcome = await plan(api, args, mode);
    if (!outcome.ok) return outcome.result;
    const { kind, project, readiness, count, blocked } = outcome.plan;
    if (kind === 'add') return refusal('This project is already launched. add_directories reaches more directories within its allowance.');
    if (blocked) return refusal(`Not launched. ${blocked}`);

    const { launch_type, available } = readiness.cost;
    const { limit } = readiness.directories;
    // Without a type this is about the API's default, which a purchase after
    // the preview can change, and the same count may fit both types.
    if (mode === 'live' && launch_type && !args.launch_type) {
      const others = await otherTypesLeft(readiness, api);
      if (!others.ok) return failure(others.error);
      if (others.data.length > 0) return refusal(UNNAMED_TYPE);
    }
    if (args.confirm_selected !== count) return refusal(MISMATCH);

    const charge = chargeAfter(readiness);
    if (mode === 'live') {
      const growing = args.auto_replace === true || (args.auto_replace === undefined && !includes(args.directories) && project.auto_replace);
      const final = finalSize(readiness);
      // A yes to a launch without a charge is no yes to one with it.
      const charged = readiness.cost.recharge ? `_${readiness.cost.recharge.amount_cents}` : '';
      const consent = await confirm(
        launch_type ? `launch_${project.id}_${launch_type}_${limit}_${count}${charged}` : `launch_${project.id}_${count}`,
        `Launch ${project.name} (${project.url}) on ${count} ${directories(count)}? This spends ${
          available === 1 ? 'your last launch' : `one of your ${available} launches`
        }${ofSize(readiness)}, and the directories write to ${project.contact_email}.${
          charge ? ` Auto-recharge then ${charge}.` : ''
        }${
          final ? ` The size is final: ${final}.` : ''
        }${growing ? ` Auto-replace is on: within a day the free allowance fills up to ${limit}.` : ''}`,
      );
      if (consent.kind === 'ask') return consent.result;
      if (consent.kind === 'declined') return declined();
    }

    const result = await api.request<S['Project']>({
      method: 'POST',
      path: `/projects/${args.project_id}/launch`,
      // The type this check returned, so nothing bought meanwhile changes it.
      // An API that returned none gets only what the user named.
      json: { ...body(args), launch_type: launch_type ?? args.launch_type },
      idempotent: true,
    });
    if (!result.ok) return failure(result.error);
    return success({
      project: projectRow(result.data),
      allowance: pick(result.data.allowance, ALLOWANCE),
      spent:
        mode === 'live'
          ? `one launch${ofSize(readiness)}`
          : `one test launch${ofSize(readiness)}: test listings settle within about 15 minutes, and nothing is submitted`,
      charge: charge ? `It was the last one, so auto-recharge now ${charge}. If the payment goes through, whoami shows them within a minute.` : undefined,
      next: 'Track it with get_project (progress counts) and list_listings; list_events with since shows what changed.',
    });
  },
});

export const addDirectories = defineTool({
  name: 'add_directories',
  title: 'Add directories to a launched project',
  description: (transport) =>
    `Submits a launched project to more directories from its free allowance (no launch is spent). Refuses unless confirm_selected equals the directory count preview_launch returns for the same arguments. ${liveQuestion(transport)} An include longer than the free allowance is refused; a directory already listed answers invalid_directories.`,
  operations: ['addProjectListings', 'getProjectReadiness', 'getProject', 'listProjectDirectories', 'getAccount'],
  // It submits to third-party directories, and the API has no call that withdraws a submission.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  input: z.object({
    project_id: projectId,
    directories: directorySelection,
    excluded_directories: requestFields.excluded_directories,
    confirm_selected: z.number().int().min(0).describe('The directory count from preview_launch that the user agreed to'),
  }),
  async run(args, { api, mode, confirm }) {
    const outcome = await plan(api, args, mode);
    if (!outcome.ok) return outcome.result;
    const { kind, project, count, blocked } = outcome.plan;
    if (kind === 'launch') return refusal('This project is not launched yet: launch_project starts it.');
    if (blocked) return refusal(`Nothing added. ${blocked}`);
    if (args.confirm_selected !== count) return refusal(MISMATCH);

    if (mode === 'live') {
      const consent = await confirm(
        `add_${project.id}_${count}`,
        `Submit ${project.name} (${project.url}) to ${count} more ${directories(count)} from its free allowance? No launch is spent.`,
      );
      if (consent.kind === 'ask') return consent.result;
      if (consent.kind === 'declined') return declined();
    }

    const result = await api.request<S['Project']>({
      method: 'POST',
      path: `/projects/${args.project_id}/listings`,
      json: body(args),
      idempotent: true,
    });
    if (!result.ok) return failure(result.error);
    return success({ project: projectRow(result.data), allowance: pick(result.data.allowance, ALLOWANCE) });
  },
});

// Only what was sent, with an empty list kept: [] clears the exclusions.
function body(args: Request): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (args.directories !== undefined) out.directories = args.directories;
  if (args.excluded_directories !== undefined) out.excluded_directories = args.excluded_directories;
  if (args.auto_replace !== undefined) out.auto_replace = args.auto_replace;
  return out;
}
