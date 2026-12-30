import { describe, expect, it, vi } from 'vitest';
import type { Confirm } from '../src/tools/consent.js';
import { listed, TOOLS } from '../src/tools/index.js';
import type { LocalFiles, ToolSpec } from '../src/tools/types.js';
import { context, example, json, out, textOf, type Route } from './helpers.js';

const tool = (name: string) => TOOLS.find((item) => item.name === name) as ToolSpec;
const PROJECT = 'prj_4QzX1m9Lr2Vb7Nc8Tk3HwP';
const route = (method: string, path: RegExp, respond: Route['respond']): Route => ({ method, path, respond });
const dir = (index: number) => `dir_${String(index).padStart(22, '0')}`;

describe('which tools are listed', () => {
  const names = (mode: 'live' | 'test' | null, transport: 'stdio' | 'http') =>
    TOOLS.filter((item) => listed(item, mode, transport)).map((item) => item.name);

  it('shows test helpers only to test keys, and share links never to them', () => {
    expect(names('test', 'stdio')).toContain('advance_test_listing');
    expect(names('test', 'stdio')).not.toContain('create_share_link');
    expect(names('live', 'stdio')).toContain('create_share_link');
    expect(names('live', 'stdio')).not.toContain('advance_test_listing');
  });

  it('shows the live set when there is no key, so a registry that runs the package sees the real tools', () => {
    expect(names(null, 'stdio')).toEqual(names('live', 'stdio'));
    // Over HTTP only where OAuth is not set up: with it, nothing is listed before a sign-in.
    expect(names(null, 'http')).toEqual(names('live', 'http'));
  });

  it('saves files only on stdio', () => {
    expect(names('live', 'stdio')).toContain('save_report_file');
    expect(names('live', 'http')).not.toContain('save_report_file');
  });

  it('offers a local file path for images only on stdio', () => {
    const logo = tool('set_logo').input as (transport: string) => { shape: Record<string, unknown> };
    expect(Object.keys(logo('stdio').shape)).toContain('file_path');
    expect(Object.keys(logo('http').shape)).not.toContain('file_path');
  });

  it('keeps auto_replace out of project edits: it can submit at once', () => {
    const shape = (name: string) => Object.keys((tool(name).input as { shape: Record<string, unknown> }).shape);
    expect(shape('update_project')).not.toContain('auto_replace');
    expect(shape('create_project')).not.toContain('auto_replace');
    expect(shape('launch_project')).toContain('auto_replace');
  });
});

describe('whoami', () => {
  it('joins the key and the account, and keeps test launches apart from bought ones', async () => {
    const { ctx, calls } = context([
      route('GET', /\/ping$/, () => json(example('getPing'))),
      route('GET', /\/account$/, () => json(example('getAccount'))),
    ]);
    const result = out(await tool('whoami').run({}, ctx));
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ mode: 'test', key_permissions: expect.any(String), test_launches: expect.any(Object) });
    expect(result.structuredContent.launches).toBeUndefined();
    expect(textOf(result)).toContain('nothing is submitted');
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual(['/v1/ping', '/v1/account']);
  });

  const whoami = async (account: object, mode: 'live' | 'test') => {
    const { ctx } = context([route('GET', /\/ping$/, () => json(example('getPing'))), route('GET', /\/account$/, () => json(account))], { mode });
    return out(await tool('whoami').run({}, ctx)).structuredContent;
  };

  it('shows what is left of each launch type, a type with none left included', async () => {
    const answer = await whoami(example('getAccount', '200', 'two_launch_types'), 'live');
    expect(answer.launches).toEqual({
      available: 5,
      used: 8,
      total: 13,
      by_type: [
        { launch_type: 'scale', directories: 200, available: 2 },
        { launch_type: 'growth', directories: 100, available: 0 },
        { launch_type: 'starter', directories: 50, available: 3 },
      ],
    });
  });

  it('says that test launches are one balance, which every row of by_type repeats', async () => {
    const answer = await whoami(example('getAccount'), 'test');
    expect(answer.test_launches.by_type.map((row: { available: number }) => row.available)).toEqual([97, 97, 97]);
    expect(answer.note).toContain('one balance for every launch type');
  });

  it('leaves by_type out where the API has none', async () => {
    for (const mode of ['live', 'test'] as const) {
      const account = { ...example('getAccount'), livemode: mode === 'live', launches: { available: 97, used: 3, total: 100 } };
      const answer = await whoami(account, mode);
      expect(answer[mode === 'live' ? 'launches' : 'test_launches']).toEqual({ available: 97, used: 3, total: 100 });
      expect(answer.note).not.toContain('launch type');
    }
  });
});

describe('create_project and update_project', () => {
  it('creates with an Idempotency-Key and tells the next steps for test mode', async () => {
    const { ctx, calls } = context([route('POST', /\/projects$/, () => json(example('createProject'), 201))]);
    const result = await tool('create_project').run({ url: 'https://acme.test' }, ctx);
    expect(out(result).isError).toBeFalsy();
    expect(calls[0]?.headers.get('idempotency-key')).toBeTruthy();
    expect(await calls[0]?.json()).toEqual({ url: 'https://acme.test' });
    expect(textOf(result)).toContain('placeholders');
  });

  it('refuses an update with nothing in it, without calling the API', async () => {
    const { ctx, calls } = context([]);
    const result = out(await tool('update_project').run({ project_id: PROJECT }, ctx));
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('sends only the fields that change, empty lists included', async () => {
    const { ctx, calls } = context([route('PATCH', /\/projects\/prj_/, () => json(example('updateProject')))]);
    await tool('update_project').run({ project_id: PROJECT, tagline: null, excluded_directories: [] }, ctx);
    expect(await calls[0]?.json()).toEqual({ tagline: null, excluded_directories: [] });
  });
});

describe('images', () => {
  const files: LocalFiles = {
    read: vi.fn(async () => ({ bytes: new Uint8Array([137, 80, 78, 71]), type: 'image/png', extension: 'png' })),
    write: vi.fn(),
  };

  it('needs exactly one of url and file_path', async () => {
    const { ctx, calls } = context([], { files });
    expect(out(await tool('set_logo').run({ project_id: PROJECT }, ctx)).isError).toBe(true);
    expect(out(await tool('set_logo').run({ project_id: PROJECT, url: 'https://a.test/x.png', file_path: '/x.png' }, ctx)).isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('imports a URL as JSON', async () => {
    const { ctx, calls } = context([route('PUT', /\/logo$/, () => json(example('setProjectLogo')))], { files });
    const result = out(await tool('set_logo').run({ project_id: PROJECT, url: 'https://a.test/x.png' }, ctx));
    expect(result.isError).toBeFalsy();
    expect(await calls[0]?.json()).toEqual({ url: 'https://a.test/x.png' });
  });

  it('uploads a local file as multipart under a neutral name', async () => {
    const { ctx, calls } = context([route('POST', /\/screenshots$/, () => json(example('addProjectScreenshot')))], { files });
    const result = out(await tool('add_screenshot').run({ project_id: PROJECT, file_path: 'Jane Doe dashboard.png' }, ctx));
    expect(result.isError).toBeFalsy();
    expect(calls[0]?.headers.get('content-type')).toMatch(/^multipart\/form-data/);
    const form = await calls[0]?.formData();
    expect((form?.get('file') as File).name).toBe('screenshot.png');
  });
});

describe('preview, launch and add', () => {
  const ready = (overrides: Record<string, any> = {}) => {
    const base = example('getProjectReadiness');
    return { ...base, ready: true, missing: [], cost: { launches: 1, launch_type: 'scale', available: 3 }, ...overrides };
  };
  // A launched project: no launch left to spend on it, and `selected` directories to add.
  const launched = (selected: number) =>
    ready({ cost: { launches: 0, launch_type: null, available: 3 }, directories: { selected, limit: 40, top_domain_rating: 70, median_domain_rating: 50 } });
  const added = () => route('POST', /\/listings$/, () => json(example('addProjectListings'), 202));
  const project = () => ({ ...example('getProject'), id: PROJECT });
  // 10 fitting directories (2 suggested, 8 open), 1 excluded and 1 article platform.
  const choices = () => {
    const base = example('listProjectDirectories');
    const row = base.directories[0];
    const entry = (index: number, state: string, kind = 'directory') => ({ ...row, state, directory: { ...row.directory, id: dir(index), kind } });
    base.limit = 100;
    base.directories = [
      ...[0, 1].map((index) => entry(index, 'suggested')),
      ...[2, 3, 4, 5, 6, 7, 8, 9].map((index) => entry(index, 'open')),
      entry(10, 'excluded'),
      entry(11, 'open', 'article'),
    ];
    return base;
  };
  const SIZES = { scale: 200, growth: 100, starter: 50 };
  type Left = Partial<Record<keyof typeof SIZES, number>>;
  // The account of an agency with so many launches left of each type.
  const account = (left: Left) => ({
    ...example('getAccount', '200', 'two_launch_types'),
    launches: {
      by_type: Object.entries(SIZES).map(([launch_type, directories]) => ({ launch_type, directories, available: left[launch_type as keyof typeof SIZES] ?? 0 })),
    },
  });
  const routes = (readiness: object, extra: Route[] = []) => [
    route('GET', /\/account$/, () => json(account({ scale: 3 }))),
    route('GET', /\/projects\/prj_[^/]+$/, () => json(project())),
    route('GET', /\/readiness$/, () => json(readiness)),
    route('GET', /\/projects\/prj_[^/]+\/directories$/, () => json(choices())),
    ...extra,
  ];
  const posts = (calls: Request[]) => calls.filter((call) => call.method === 'POST');

  it('previews the auto pick with the readiness count', async () => {
    const readiness = ready();
    const { ctx } = context(routes(readiness));
    const result = out(await tool('preview_launch').run({ project_id: PROJECT }, ctx));
    expect(result.structuredContent).toMatchObject({ for: 'launch_project', would_submit: readiness.directories.selected });
    expect(textOf(result)).toContain(`confirm_selected: ${readiness.directories.selected}`);
  });

  it('passes on how many directories take only free products', async () => {
    const base = ready();
    const { ctx } = context(routes({ ...base, not_matching: { ...base.not_matching, free_only: 3 } }));
    const result = out(await tool('preview_launch').run({ project_id: PROJECT }, ctx));
    expect(result.structuredContent.readiness.not_matching.free_only).toBe(3);
  });

  it('counts an exclude list and a replaced exclusion list the way the API picks', async () => {
    const { ctx } = context(routes(ready()));
    const exclude = out(await tool('preview_launch').run({ project_id: PROJECT, directories: { exclude: [dir(0)] } }, ctx));
    expect(exclude.structuredContent.would_submit).toBe(9);
    const replaced = out(await tool('preview_launch').run({ project_id: PROJECT, excluded_directories: [] }, ctx));
    expect(replaced.structuredContent.would_submit).toBe(11);
  });

  it('counts include with auto_replace as the size it grows to', async () => {
    const { ctx } = context(routes(ready()));
    const plain = out(await tool('preview_launch').run({ project_id: PROJECT, directories: { include: [dir(0), dir(11)] } }, ctx));
    expect(plain.structuredContent.would_submit).toBe(2);
    const growing = out(
      await tool('preview_launch').run({ project_id: PROJECT, directories: { include: [dir(0), dir(11)] }, auto_replace: true }, ctx),
    );
    expect(growing.structuredContent.would_submit).toBe(11);
  });

  it('says why a launch cannot happen, without launching', async () => {
    const missing = context(routes(ready({ ready: false, missing: ['logo'] })));
    const result = out(await tool('launch_project').run({ project_id: PROJECT, confirm_selected: 10 }, missing.ctx));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('logo');
    const none = context(routes(ready({ ready: false, cost: { launches: 1, available: 0 } })));
    expect(textOf(await tool('launch_project').run({ project_id: PROJECT, confirm_selected: 10 }, none.ctx))).toContain('set_test_launches');
    const launched = context(routes(ready({ cost: { launches: 0, available: 3 } })));
    expect(textOf(await tool('launch_project').run({ project_id: PROJECT, confirm_selected: 10 }, launched.ctx))).toContain('add_directories');
    expect([...missing.calls, ...none.calls, ...launched.calls].filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('refuses a count that does not match, and does not hand over the right one', async () => {
    const readiness = ready();
    const selected = readiness.directories.selected;
    const { ctx, calls } = context(routes(readiness));
    const result = out(await tool('launch_project').run({ project_id: PROJECT, confirm_selected: selected + 1 }, ctx));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('preview_launch');
    expect(textOf(result)).not.toContain(String(selected));
    expect(posts(calls)).toHaveLength(0);
  });

  it('launches with the same arguments once the count matches', async () => {
    const { ctx, calls } = context(routes(ready(), [route('POST', /\/launch$/, () => json(example('launchProject'), 202))]));
    const args = { project_id: PROJECT, directories: { exclude: [dir(0)] }, excluded_directories: [] };
    // The empty list frees the excluded directory: 11 fit, 10 without the exclude.
    expect(out(await tool('launch_project').run({ ...args, confirm_selected: 9 }, ctx)).isError).toBe(true);
    const result = out(await tool('launch_project').run({ ...args, confirm_selected: 10 }, ctx));
    expect(result.isError, textOf(result)).toBeFalsy();
    expect(posts(calls)).toHaveLength(1);
    expect(posts(calls)[0]?.headers.get('idempotency-key')).toBeTruthy();
    expect(await posts(calls)[0]?.json()).toEqual({ launch_type: 'scale', directories: { exclude: [dir(0)] }, excluded_directories: [] });
    expect(textOf(result)).toContain('test launch');
  });

  describe('asking the person with a live key', () => {
    const ask = (answer: Awaited<ReturnType<Confirm>>) => vi.fn<Confirm>(async () => answer);

    it('launches only after the person confirms', async () => {
      const readiness = ready();
      const confirm = ask({ kind: 'confirmed' });
      const { ctx, calls } = context(routes(readiness, [route('POST', /\/launch$/, () => json(example('launchProject'), 202))]), {
        mode: 'live',
        confirm,
      });
      const result = out(await tool('launch_project').run({ project_id: PROJECT, confirm_selected: readiness.directories.selected }, ctx));
      expect(result.isError).toBeFalsy();
      expect(confirm).toHaveBeenCalledOnce();
      expect(confirm.mock.calls[0]?.[1]).toMatch(/spends one of your 3 launches/);
      expect(posts(calls)).toHaveLength(1);
    });

    it('names the API\'s limit when auto-replace will fill the allowance', async () => {
      const readiness = ready({ directories: { selected: 87, limit: 200, top_domain_rating: 92, median_domain_rating: 48 } });
      const confirm = ask({ kind: 'confirmed' });
      const { ctx } = context(routes(readiness, [route('POST', /\/launch$/, () => json(example('launchProject'), 202))]), {
        mode: 'live',
        confirm,
      });
      await tool('launch_project').run({ project_id: PROJECT, confirm_selected: 87, auto_replace: true }, ctx);
      expect(confirm.mock.calls[0]?.[1]).toContain('fills up to 200.');
    });

    it('does nothing when the person declines', async () => {
      const readiness = ready();
      const { ctx, calls } = context(routes(readiness), { mode: 'live', confirm: ask({ kind: 'declined' }) });
      const result = out(await tool('launch_project').run({ project_id: PROJECT, confirm_selected: readiness.directories.selected }, ctx));
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('did not confirm');
      expect(posts(calls)).toHaveLength(0);
    });

    it('returns the question for a 2026 client to ask, without launching', async () => {
      const readiness = ready();
      const question = { resultType: 'input_required', inputRequests: {} } as never;
      const { ctx, calls } = context(routes(readiness), { mode: 'live', confirm: ask({ kind: 'ask', result: question }) });
      expect(await tool('launch_project').run({ project_id: PROJECT, confirm_selected: readiness.directories.selected }, ctx)).toBe(question);
      expect(posts(calls)).toHaveLength(0);
    });

    it('never asks in test mode', async () => {
      const readiness = ready();
      const confirm = ask({ kind: 'declined' });
      const { ctx } = context(routes(readiness, [route('POST', /\/launch$/, () => json(example('launchProject'), 202))]), { confirm });
      expect(out(await tool('launch_project').run({ project_id: PROJECT, confirm_selected: readiness.directories.selected }, ctx)).isError).toBeFalsy();
      expect(confirm).not.toHaveBeenCalled();
    });

    it('adds directories only after the person confirms', async () => {
      const confirm = ask({ kind: 'confirmed' });
      const { ctx, calls } = context(routes(launched(37), [added()]), { mode: 'live', confirm });
      const result = out(await tool('add_directories').run({ project_id: PROJECT, directories: 'auto', confirm_selected: 37 }, ctx));
      expect(result.isError, textOf(result)).toBeFalsy();
      expect(confirm).toHaveBeenCalledOnce();
      expect(confirm.mock.calls[0]?.[1]).toMatch(/to 37 more directories/);
      expect(posts(calls)).toHaveLength(1);
    });

    it('adds nothing when the person declines', async () => {
      const confirm = ask({ kind: 'declined' });
      const { ctx, calls } = context(routes(launched(37)), { mode: 'live', confirm });
      const result = out(await tool('add_directories').run({ project_id: PROJECT, directories: 'auto', confirm_selected: 37 }, ctx));
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('did not confirm');
      expect(confirm).toHaveBeenCalledOnce();
      expect(posts(calls)).toHaveLength(0);
    });
  });

  it('adds to a launched project only with a selection and a matching count', async () => {
    const { ctx, calls } = context(routes(launched(4), [added()]));
    const result = out(await tool('add_directories').run({ project_id: PROJECT, directories: 'auto', confirm_selected: 4 }, ctx));
    expect(result.isError, textOf(result)).toBeFalsy();
    expect(await posts(calls)[0]?.json()).toEqual({ directories: 'auto' });
    const draft = context(routes(ready()));
    expect(textOf(await tool('add_directories').run({ project_id: PROJECT, directories: 'auto', confirm_selected: 4 }, draft.ctx))).toContain(
      'launch_project',
    );
  });

  it('refuses an add whose count does not match, and does not hand over the right one', async () => {
    const { ctx, calls } = context(routes(launched(37), [added()]));
    const result = out(await tool('add_directories').run({ project_id: PROJECT, directories: 'auto', confirm_selected: 38 }, ctx));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('preview_launch');
    expect(textOf(result)).not.toContain('37');
    expect(posts(calls)).toHaveLength(0);
  });

  it('refuses an add of more directories than the free allowance, in the preview too', async () => {
    const include = [0, 1, 2, 3, 4].map(dir);
    const { ctx, calls } = context(routes({ ...launched(4), directories: { selected: 4, limit: 4 } }, [added()]));
    const why = 'This list has 5 directories, more than the free allowance of 4.';
    const preview = out(await tool('preview_launch').run({ project_id: PROJECT, directories: { include } }, ctx)).structuredContent;
    expect(preview).toMatchObject({ for: 'add_directories', blocked: why });
    expect(preview.next).toBeUndefined();
    expect(textOf(await tool('add_directories').run({ project_id: PROJECT, directories: { include }, confirm_selected: 5 }, ctx))).toBe(`Nothing added. ${why}`);
    expect(posts(calls)).toHaveLength(0);
    const all = await tool('add_directories').run({ project_id: PROJECT, directories: { include: include.slice(1) }, confirm_selected: 4 }, ctx);
    expect(out(all).isError, textOf(all)).toBeFalsy();
  });

  it('says 1 directory, in the next step and in the question', async () => {
    const confirm = vi.fn<Confirm>(async () => ({ kind: 'confirmed' }));
    const one = { project_id: PROJECT, directories: { include: [dir(0)] } };
    const draft = context(routes(ready(), [route('POST', /\/launch$/, () => json(example('launchProject'), 202))]), { mode: 'live', confirm });
    expect(out(await tool('preview_launch').run(one, draft.ctx)).structuredContent.next).toContain('Show the user: 1 directory for Ledgerly');
    await tool('launch_project').run({ ...one, confirm_selected: 1 }, draft.ctx);
    const running = context(routes(launched(4), [added()]), { mode: 'live', confirm });
    expect(out(await tool('preview_launch').run(one, running.ctx)).structuredContent.next).toContain('Show the user: 1 directory for Ledgerly');
    await tool('add_directories').run({ ...one, confirm_selected: 1 }, running.ctx);
    expect(confirm.mock.calls.map(([, message]) => message)).toEqual([
      expect.stringContaining('on 1 directory? This spends'),
      expect.stringContaining('to 1 more directory from its free allowance?'),
    ]);
  });

  describe('launch types', () => {
    const BILLING = 'Launches are bought in the agency console: https://app.submitator.com/agency/billing';
    const FINAL = 'a project launched on 50 directories cannot be raised to 200 later';

    // The API for an agency that has bought the types in `left` and has so many
    // launches left of each. A request without launch_type is about the largest
    // of them, as in the API, and 120 directories fit the project.
    function agency(
      left: Left,
      options: {
        mode?: 'live' | 'test';
        confirm?: Confirm;
        launch?: Route['respond'];
        account?: Route['respond'];
        recharge?: { launches: number; amount_cents: number };
      } = {},
    ) {
      const bought = () => Object.keys(SIZES).find((type) => type in left) ?? 'scale';
      const typeOf = (request: Request) => (new URL(request.url).searchParams.get('launch_type') ?? bought()) as keyof typeof SIZES;
      const readiness = (request: Request) => {
        const type = typeOf(request);
        const available = left[type] ?? 0;
        // As the API: the charge shows while the last one of its type is left.
        const recharge = options.recharge && available === 1 ? options.recharge : null;
        return ready({
          ready: available > 0,
          directories: { selected: Math.min(120, SIZES[type]), limit: SIZES[type], top_domain_rating: 92, median_domain_rating: 48 },
          cost: { launches: 1, launch_type: type, available, recharge },
        });
      };
      return context(
        [
          route('GET', /\/account$/, options.account ?? (() => json(account(left)))),
          route('GET', /\/projects\/prj_[^/]+$/, () => json(project())),
          route('GET', /\/readiness$/, (request) => json(readiness(request))),
          route('GET', /\/projects\/prj_[^/]+\/directories$/, (request) => json({ ...choices(), limit: SIZES[typeOf(request)] })),
          route('POST', /\/launch$/, options.launch ?? (() => json(example('launchProject'), 202))),
        ],
        { mode: options.mode ?? 'live', ...(options.confirm ? { confirm: options.confirm } : {}) },
      );
    }
    const paths = (calls: Request[]) => calls.map((call) => new URL(call.url)).map((url) => url.pathname.split('/').pop() + url.search);
    const include = (count: number) => ({ include: Array.from({ length: count }, (_, index) => dir(index)) });
    const tooMany = () => json({ error: { code: 'rate_limited', message: 'Too many requests this hour.' } }, 429);

    it('previews the type the person names, and names it with its size in the next step', async () => {
      const { ctx, calls } = agency({ scale: 2, starter: 3 });
      const result = out(await tool('preview_launch').run({ project_id: PROJECT, launch_type: 'starter' }, ctx)).structuredContent;
      expect(result).toMatchObject({
        for: 'launch_project',
        would_submit: 50,
        readiness: { directories: { selected: 50, limit: 50 }, cost: { launches: 1, launch_type: 'starter', available: 3 } },
      });
      expect(result.next).toBe(
        `Show the user: 50 directories for Ledgerly (https://ledgerly.test), mail to founder@ledgerly.test, one of the 3 remaining launches of 50 directories (starter), and that ${FINAL}. If they agree, call launch_project with the same arguments, launch_type: starter and confirm_selected: 50.`,
      );
      expect(paths(calls)).toEqual([PROJECT, 'readiness?launch_type=starter']);
    });

    it('names the type when the person did not, so the launch is of the type they saw', async () => {
      const { ctx, calls } = agency({ scale: 1, starter: 3 });
      const result = out(await tool('preview_launch').run({ project_id: PROJECT }, ctx)).structuredContent;
      expect(result.next).toBe(
        'Show the user: 120 directories for Ledgerly (https://ledgerly.test), mail to founder@ledgerly.test, the last launch of 200 directories (scale). If they agree, call launch_project with the same arguments, launch_type: scale and confirm_selected: 120.',
      );
      expect(paths(calls)).toEqual([PROJECT, 'readiness']);
    });

    it('launches the type its own check returned, whether or not the call names one', async () => {
      const all = { scale: 1, growth: 1, starter: 1 };
      for (const [left, args, type, count] of [
        [{ scale: 1 }, {}, 'scale', 120],
        [{ growth: 1 }, {}, 'growth', 100],
        [all, { launch_type: 'scale' }, 'scale', 120],
        [all, { launch_type: 'growth' }, 'growth', 100],
        [all, { launch_type: 'starter' }, 'starter', 50],
      ] as const) {
        const { ctx, calls } = agency(left);
        const result = out(await tool('launch_project').run({ project_id: PROJECT, ...args, confirm_selected: count }, ctx));
        expect(result.isError, textOf(result)).toBeFalsy();
        expect(posts(calls)).toHaveLength(1);
        expect(await posts(calls)[0]?.json()).toEqual({ launch_type: type });
        expect(result.structuredContent.spent).toBe(`one launch of ${SIZES[type]} directories (${type})`);
      }
    });

    describe('a live launch that leaves the type out', () => {
      const request = { project_id: PROJECT, directories: include(3) };
      const UNNAMED =
        'Not launched: launch_type is missing, and launches of more than one type are left. Call again with the launch_type of the preview the user agreed to.';

      // The agency bought its first larger launches after the preview, and the
      // count is the same for both sizes.
      it('is refused while another type is left, and then spends the type the user saw', async () => {
        const left: Left = { starter: 3 };
        const confirm = vi.fn<Confirm>(async () => ({ kind: 'confirmed' }));
        const { ctx, calls } = agency(left, { confirm });
        const preview = out(await tool('preview_launch').run(request, ctx)).structuredContent;
        expect(preview.next).toContain('one of the 3 remaining launches of 50 directories (starter)');
        expect(preview.next).toContain('launch_type: starter and confirm_selected: 3.');

        left.scale = 2;
        const refused = await tool('launch_project').run({ ...request, confirm_selected: 3 }, ctx);
        expect(out(refused).isError).toBe(true);
        expect(textOf(refused)).toBe(UNNAMED);
        expect(confirm).not.toHaveBeenCalled();
        expect(posts(calls)).toHaveLength(0);

        const result = out(await tool('launch_project').run({ ...request, launch_type: 'starter', confirm_selected: 3 }, ctx));
        expect(result.structuredContent.spent).toBe('one launch of 50 directories (starter)');
        expect(await posts(calls)[0]?.json()).toEqual({ launch_type: 'starter', directories: include(3) });
      });

      it('hears about the type before the count, which would be of another launch', async () => {
        const { ctx } = agency({ scale: 1, starter: 1 });
        expect(textOf(await tool('launch_project').run({ project_id: PROJECT, confirm_selected: 50 }, ctx))).toBe(UNNAMED);
      });

      it('launches nothing when the account cannot be read', async () => {
        const { ctx, calls } = agency({ scale: 1 }, { account: tooMany });
        const result = await tool('launch_project').run({ ...request, confirm_selected: 3 }, ctx);
        expect(out(result).isError).toBe(true);
        expect(textOf(result)).toContain('Too many requests this hour.');
        expect(posts(calls)).toHaveLength(0);
      });
    });

    it('counts the picks of the type it checked', async () => {
      const request = { project_id: PROJECT, directories: { exclude: [dir(0)] } };
      const { ctx, calls } = agency({ scale: 1, starter: 1 });
      await tool('preview_launch').run(request, ctx);
      await tool('preview_launch').run({ ...request, launch_type: 'starter' }, ctx);
      expect(paths(calls)).toEqual([
        PROJECT, 'readiness', 'directories?launch_type=scale',
        PROJECT, 'readiness?launch_type=starter', 'directories?launch_type=starter',
      ]);
    });

    it('asks the person about the type and its size, under a key that holds both', async () => {
      const asked = async (left: Left, args: object, count: number) => {
        const confirm = vi.fn<Confirm>(async () => ({ kind: 'confirmed' }));
        const { ctx } = agency(left, { confirm });
        await tool('launch_project').run({ project_id: PROJECT, auto_replace: false, ...args, confirm_selected: count }, ctx);
        expect(confirm).toHaveBeenCalledOnce();
        return confirm.mock.calls[0];
      };
      expect(await asked({ scale: 2, starter: 3 }, { launch_type: 'starter' }, 50)).toEqual([
        `launch_${PROJECT}_starter_50_50`,
        `Launch Ledgerly (https://ledgerly.test) on 50 directories? This spends one of your 3 launches of 50 directories (starter), and the directories write to founder@ledgerly.test. The size is final: ${FINAL}.`,
      ]);
      expect(await asked({ scale: 1 }, {}, 120)).toEqual([
        `launch_${PROJECT}_scale_200_120`,
        'Launch Ledgerly (https://ledgerly.test) on 120 directories? This spends your last launch of 200 directories (scale), and the directories write to founder@ledgerly.test.',
      ]);
      // Auto-replace stops at the size of the launch too.
      expect((await asked({ growth: 2 }, { launch_type: 'growth', auto_replace: true }, 100))?.[1]).toContain(
        'a project launched on 100 directories cannot be raised to 200 later. Auto-replace is on: within a day the free allowance fills up to 100.',
      );
    });

    describe('with auto-recharge on', () => {
      const recharge = { launches: 3, amount_cents: 8_100 };
      const CHARGE = "charges the agency's saved card $81 for 3 more launches";

      it('names the charge after the last launch: in the preview, in the question and in the answer', async () => {
        const confirm = vi.fn<Confirm>(async () => ({ kind: 'confirmed' }));
        const { ctx } = agency({ starter: 1 }, { confirm, recharge });
        const preview = out(await tool('preview_launch').run({ project_id: PROJECT }, ctx)).structuredContent;
        expect(preview.readiness).toMatchObject({ cost: { available: 1, recharge } });
        expect(preview.next).toContain(`. Tell them too: auto-recharge then ${CHARGE}. If they agree, call launch_project`);

        const result = out(await tool('launch_project').run({ project_id: PROJECT, auto_replace: false, confirm_selected: 50 }, ctx));
        expect(confirm.mock.calls[0]).toEqual([
          `launch_${PROJECT}_starter_50_50_8100`,
          `Launch Ledgerly (https://ledgerly.test) on 50 directories? This spends your last launch of 50 directories (starter), and the directories write to founder@ledgerly.test. Auto-recharge then ${CHARGE}. The size is final: ${FINAL}.`,
        ]);
        expect(result.structuredContent.charge).toBe(`It was the last one, so auto-recharge now ${CHARGE}. If the payment goes through, whoami shows them within a minute.`);
      });

      it('says nothing of a charge while more are left, and keeps the cents of an odd price', async () => {
        const more = agency({ starter: 2 }, { recharge });
        const preview = out(await tool('preview_launch').run({ project_id: PROJECT }, more.ctx)).structuredContent;
        expect(JSON.stringify(preview)).not.toMatch(/recharge/i);
        const result = out(await tool('launch_project').run({ project_id: PROJECT, confirm_selected: 50 }, more.ctx));
        expect(result.structuredContent.charge).toBeUndefined();

        const odd = agency({ starter: 1 }, { recharge: { launches: 10, amount_cents: 24_950 } });
        expect(out(await tool('preview_launch').run({ project_id: PROJECT }, odd.ctx)).structuredContent.next).toContain('$249.50 for 10 more launches');

        const single = agency({ starter: 1 }, { recharge: { launches: 1, amount_cents: 2_900 } });
        expect(out(await tool('preview_launch').run({ project_id: PROJECT }, single.ctx)).structuredContent.next).toMatch(/\$29 for 1 more launch(?!es)/);
      });
    });

    it('refuses a list longer than the launch covers, with the size, and sends nothing', async () => {
      const { ctx, calls } = agency({ scale: 1, starter: 1 });
      const why = 'This list has 51 directories, more than a launch of 50 directories (starter) covers.';
      for (const auto_replace of [undefined, true]) {
        const args = { project_id: PROJECT, launch_type: 'starter', directories: include(51), auto_replace };
        const preview = out(await tool('preview_launch').run(args, ctx)).structuredContent;
        expect(preview.blocked).toBe(why);
        expect(preview).toMatchObject({ would_submit: undefined, next: undefined });
        expect(textOf(await tool('launch_project').run({ ...args, confirm_selected: 51 }, ctx))).toBe(`Not launched. ${why}`);
      }
      expect(posts(calls)).toHaveLength(0);
      // The same list fits a larger launch, and one of 50 fits this one.
      for (const [args, count] of [[{ directories: include(51) }, 51], [{ directories: include(50), launch_type: 'starter' }, 50]] as const) {
        expect(out(await tool('preview_launch').run({ project_id: PROJECT, ...args }, ctx)).structuredContent.would_submit).toBe(count);
      }
    });

    it.each([
      [{ scale: 0, starter: 3 }, {}, 'No launches of 200 directories left. 3 launches of 50 directories are left: call preview_launch again with launch_type starter.'],
      [{ scale: 0, growth: 1 }, {}, 'No launches of 200 directories left. 1 launch of 100 directories is left: call preview_launch again with launch_type growth.'],
      [
        { scale: 2, growth: 1 },
        { launch_type: 'starter' },
        'No launches of 50 directories left. 2 launches of 200 directories and 1 launch of 100 directories are left: call preview_launch again with launch_type scale or growth.',
      ],
      [{}, {}, `No launches of 200 directories left. ${BILLING}`],
    ] as const)('with none left of the type and %j left, says so and never launches another: %j', async (left, args, why) => {
      const { ctx, calls } = agency(left);
      const preview = out(await tool('preview_launch').run({ project_id: PROJECT, ...args }, ctx)).structuredContent;
      expect(preview.blocked).toBe(why);
      expect(preview.would_submit).toBeUndefined();
      const result = out(await tool('launch_project').run({ project_id: PROJECT, ...args, confirm_selected: preview.readiness.directories.selected }, ctx));
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe(`Not launched. ${why}`);
      expect(posts(calls)).toHaveLength(0);
    });

    it('still says which type has none left when the account cannot be read', async () => {
      const { ctx } = agency({ scale: 0, starter: 3 }, { account: tooMany });
      expect(out(await tool('preview_launch').run({ project_id: PROJECT }, ctx)).structuredContent.blocked).toBe(
        'No launches of 200 directories left. whoami shows what is left of the other types.',
      );
    });

    it('does not read the account for a preview that goes through, nor for a launch that names its type', async () => {
      const { ctx, calls } = agency({ scale: 1, starter: 1 });
      await tool('preview_launch').run({ project_id: PROJECT }, ctx);
      await tool('launch_project').run({ project_id: PROJECT, launch_type: 'scale', confirm_selected: 120 }, ctx);
      expect(posts(calls)).toHaveLength(1);
      expect(paths(calls)).not.toContain('account');
    });

    // Every type shows the same number there, so no text may give it to one of them.
    it('in test mode spends from one balance, and names the type all the same', async () => {
      const some = agency({ scale: 5, growth: 5, starter: 5 }, { mode: 'test' });
      const preview = out(await tool('preview_launch').run({ project_id: PROJECT, launch_type: 'starter' }, some.ctx)).structuredContent;
      expect(preview.next).toContain(`one of the 5 remaining test launches, as a launch of 50 directories (starter), and that ${FINAL}.`);
      const last = agency({ scale: 1, growth: 1, starter: 1 }, { mode: 'test' });
      expect(out(await tool('preview_launch').run({ project_id: PROJECT }, last.ctx)).structuredContent.next).toContain(
        'the last test launch, as a launch of 200 directories (scale).',
      );
      for (const [args, count, spent] of [[{ launch_type: 'starter' }, 50, '50 directories (starter)'], [{}, 120, '200 directories (scale)']] as const) {
        const result = out(await tool('launch_project').run({ project_id: PROJECT, ...args, confirm_selected: count }, some.ctx));
        expect(result.structuredContent.spent).toBe(
          `one test launch of ${spent}: test listings settle within about 15 minutes, and nothing is submitted`,
        );
      }
      expect(paths(some.calls)).not.toContain('account');
      const none = agency({}, { mode: 'test' });
      expect(out(await tool('preview_launch').run({ project_id: PROJECT, launch_type: 'starter' }, none.ctx)).structuredContent.blocked).toBe(
        'No test launches left: set_test_launches sets more.',
      );
      expect(paths(none.calls)).not.toContain('account');
    });

    // Somebody else spent the last one between the check and the launch.
    it('leaves a 402 to the words of the API, which know what is left', async () => {
      const refused = example('launchProject', '402', 'other_type_left');
      const { ctx } = agency({ scale: 1 }, { launch: () => json(refused, 402) });
      const text = textOf(await tool('launch_project').run({ project_id: PROJECT, confirm_selected: 120 }, ctx));
      expect(text).toContain(refused.error.message);
      expect(text).toContain('Parameter: launch_type');
      // The user has not seen a launch of the type the API offers.
      expect(text).toContain(`Call preview_launch before another launch: it shows what is left. ${BILLING}`);
      expect(text).not.toContain('No launches left');
    });

    describe('with an API that does not know them yet', () => {
      const old = (available = 3) => ready({ cost: { launches: 1, available } });
      const sentences = { live: 'one launch', test: 'one test launch: test listings settle within about 15 minutes, and nothing is submitted' };
      const left = { live: 'one of the 3 remaining launches', test: 'one of the 3 remaining test launches' };

      it.each(['live', 'test'] as const)('sends no type and names none (%s key)', async (mode) => {
        const confirm = vi.fn<Confirm>(async () => ({ kind: 'confirmed' }));
        const { ctx, calls } = context(routes(old(), [route('POST', /\/launch$/, () => json(example('launchProject'), 202))]), { mode, confirm });
        const args = { project_id: PROJECT, directories: { exclude: [dir(0)] }, auto_replace: false };
        const preview = out(await tool('preview_launch').run(args, ctx)).structuredContent;
        expect(preview.readiness.cost).toEqual({ launches: 1, available: 3 });
        expect(preview.next).toBe(
          `Show the user: 9 directories for Ledgerly (https://ledgerly.test), mail to founder@ledgerly.test, ${left[mode]}. If they agree, call launch_project with the same arguments and confirm_selected: 9.`,
        );
        const result = out(await tool('launch_project').run({ ...args, confirm_selected: 9 }, ctx));
        expect(result.structuredContent.spent).toBe(sentences[mode]);
        expect(await posts(calls)[0]?.json()).toEqual({ directories: { exclude: [dir(0)] }, auto_replace: false });
        expect(calls.filter((call) => new URL(call.url).search !== '')).toEqual([]);
        expect(paths(calls)).not.toContain('account');
        if (mode === 'live') {
          expect(confirm.mock.calls[0]).toEqual([
            `launch_${PROJECT}_9`,
            'Launch Ledgerly (https://ledgerly.test) on 9 directories? This spends one of your 3 launches, and the directories write to founder@ledgerly.test.',
          ]);
        }
      });

      it('says what it said when no launch is left, without another request', async () => {
        const { ctx, calls } = context(routes(old(0)), { mode: 'live' });
        expect(out(await tool('preview_launch').run({ project_id: PROJECT }, ctx)).structuredContent.blocked).toBe(`No launches left. ${BILLING}`);
        expect(paths(calls)).toEqual([PROJECT, 'readiness']);
      });

      const refused = { error: { code: 'unknown_parameter', message: 'launch_type is not a parameter of this operation.', param: 'launch_type' } };

      it('passes on its refusal of a type the person named, and launches nothing', async () => {
        const respond = (request: Request) => (new URL(request.url).searchParams.has('launch_type') ? json(refused, 400) : json(old()));
        const { ctx, calls } = context([route('GET', /\/readiness$/, respond), ...routes(old())]);
        for (const name of ['preview_launch', 'launch_project']) {
          const result = out(await tool(name).run({ project_id: PROJECT, launch_type: 'starter', confirm_selected: 50 }, ctx));
          expect(result.isError).toBe(true);
          expect(textOf(result)).toContain('launch_type is not a parameter of this operation.');
        }
        expect(posts(calls)).toHaveLength(0);
      });

      // Without it, the launch would spend the one size that API knows.
      it('never drops a type the person named, even when the check did not mind it', async () => {
        const { ctx, calls } = context(routes(old(), [route('POST', /\/launch$/, () => json(refused, 400))]));
        const result = await tool('launch_project').run({ project_id: PROJECT, launch_type: 'starter', confirm_selected: old().directories.selected }, ctx);
        expect(await posts(calls)[0]?.json()).toEqual({ launch_type: 'starter' });
        expect(out(result).isError).toBe(true);
      });
    });
  });
});

describe('create_share_link', () => {
  it('returns the current link instead of replacing it', async () => {
    const { ctx, calls } = context([route('GET', /\/share_link$/, () => json(example('getShareLink')))], { mode: 'live' });
    const result = out(await tool('create_share_link').run({ project_id: PROJECT }, ctx));
    expect(result.structuredContent).toMatchObject({ existing: true });
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('creates one when there is none, or when asked to replace', async () => {
    const notFound = { error: { code: 'not_found', message: 'No share link.' } };
    const { ctx, calls } = context(
      [route('GET', /\/share_link$/, () => json(notFound, 404)), route('POST', /\/share_link$/, () => json(example('createShareLink'), 201))],
      { mode: 'live' },
    );
    expect(out(await tool('create_share_link').run({ project_id: PROJECT }, ctx)).structuredContent).toMatchObject({ existing: false });
    await tool('create_share_link').run({ project_id: PROJECT, replace: true }, ctx);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(2);
    expect(calls.filter((call) => call.method === 'GET')).toHaveLength(1);
  });
});

describe('list_events', () => {
  const event = (id: number, createdAt: string) => ({ ...example('getEvent'), id: `evt_${String(id).padStart(22, '0')}`, created_at: createdAt });
  const page = (events: unknown[], hasMore: boolean, next: string) => ({ object: 'list', data: events, has_more: hasMore, next_cursor: next });

  it('walks forward to the changes since a time and keeps the cursor', async () => {
    const pages = [page([event(1, '2026-10-01T00:00:00Z'), event(2, '2026-10-20T00:00:00Z')], true, 'c1'), page([event(3, '2026-10-25T00:00:00Z')], false, 'c2')];
    let served = 0;
    const { ctx, calls } = context([route('GET', /\/events$/, () => json(pages[served++]))]);
    const body = out(await tool('list_events').run({ since: '2026-10-15T00:00:00Z' }, ctx)).structuredContent;
    expect(body.events.map((item: { id: string }) => item.id.slice(-1))).toEqual(['2', '3']);
    expect(body).toMatchObject({ next_cursor: 'c2', complete: true, scanned_until: '2026-10-25T00:00:00Z' });
    expect(new URL(calls[1]?.url ?? '').searchParams.get('cursor')).toBe('c1');
  });

  it('continues from a cursor with the same bounded walk, and says when more follow', async () => {
    const { ctx, calls } = context([route('GET', /\/events$/, () => json(page([event(1, '2026-10-29T00:00:00Z')], true, 'more')))]);
    const body = out(await tool('list_events').run({ cursor: 'start' }, ctx)).structuredContent;
    expect(calls).toHaveLength(10);
    expect(new URL(calls[0]?.url ?? '').searchParams.get('cursor')).toBe('start');
    expect(body).toMatchObject({ complete: false, next_cursor: 'more' });
    expect(body.events).toHaveLength(10);
  });

  it('explains an expired cursor', async () => {
    const expired = { error: { code: 'cursor_expired', message: 'Gone.' } };
    const { ctx } = context([route('GET', /\/events$/, () => json(expired, 410))]);
    const result = out(await tool('list_events').run({ cursor: 'old' }, ctx));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('without a cursor');
  });
});

describe('find_directories', () => {
  it('marks a directory under maintenance and leaves the mark off the others', async () => {
    const page = example('listDirectories');
    page.data[1].under_maintenance = true;
    const { ctx } = context([route('GET', /\/directories$/, () => json(page))]);
    const result = out(await tool('find_directories').run({}, ctx)).structuredContent;
    expect(result.directories.map((item: { under_maintenance?: boolean }) => item.under_maintenance)).toEqual([undefined, true, undefined]);
  });

  it('marks one read by id', async () => {
    const one = { ...example('getDirectory'), under_maintenance: true };
    const { ctx } = context([route('GET', /\/directories\/dir_[^/]+$/, () => json(one))]);
    const result = out(await tool('find_directories').run({ directory_id: one.id }, ctx)).structuredContent;
    expect(result.directory).toMatchObject({ id: one.id, under_maintenance: true });
  });

  it('marks a directory that takes only free products and leaves the mark off the others', async () => {
    const page = example('listDirectories');
    page.data[1].free_only = true;
    const { ctx } = context([route('GET', /\/directories$/, () => json(page))]);
    const result = out(await tool('find_directories').run({}, ctx)).structuredContent;
    expect(result.directories.map((item: { free_only?: boolean }) => item.free_only)).toEqual([undefined, true, undefined]);
  });

  it('marks a free-only one read by id', async () => {
    const one = { ...example('getDirectory'), free_only: true };
    const { ctx } = context([route('GET', /\/directories\/dir_[^/]+$/, () => json(one))]);
    const result = out(await tool('find_directories').run({ directory_id: one.id }, ctx)).structuredContent;
    expect(result.directory).toMatchObject({ id: one.id, free_only: true });
  });

  it('passes on the organic traffic, 1-100 for the API\'s 100, and no key without an estimate', async () => {
    const page = example('listDirectories');
    page.data[0].monthly_organic_visits = 36000;
    page.data[1].monthly_organic_visits = 100;
    page.data[2].monthly_organic_visits = null;
    const { ctx } = context([route('GET', /\/directories$/, () => json(page))]);
    const result = out(await tool('find_directories').run({}, ctx)).structuredContent;
    expect(result.directories.map((item: { monthly_organic_visits?: number | string }) => item.monthly_organic_visits))
      .toEqual([36000, '1-100', undefined]);
    expect(result.directories.filter((item: object) => 'monthly_organic_visits' in item)).toHaveLength(2);
  });

  it('passes on the organic traffic of one read by id, and leaves off a 0', async () => {
    const one = { ...example('getDirectory'), monthly_organic_visits: 49000000 };
    const { ctx } = context([route('GET', /\/directories\/dir_[^/]+$/, () => json(one))]);
    const result = out(await tool('find_directories').run({ directory_id: one.id }, ctx)).structuredContent;
    expect(result.directory).toMatchObject({ id: one.id, monthly_organic_visits: 49000000 });

    const zero = { ...example('getDirectory'), monthly_organic_visits: 0 };
    const { ctx: zeroCtx } = context([route('GET', /\/directories\/dir_[^/]+$/, () => json(zero))]);
    const none = out(await tool('find_directories').run({ directory_id: zero.id }, zeroCtx)).structuredContent;
    expect('monthly_organic_visits' in none.directory).toBe(false);
  });
});

describe('project_directories', () => {
  it('asks for the pick of the launch type the person names, and for the default one otherwise', async () => {
    const { ctx, calls } = context([
      route('GET', /\/directories$/, (request) => json({ ...example('listProjectDirectories'), limit: new URL(request.url).search === '?launch_type=starter' ? 50 : 200 })),
    ]);
    expect(out(await tool('project_directories').run({ project_id: PROJECT, launch_type: 'starter' }, ctx)).structuredContent.pick_limit).toBe(50);
    expect(out(await tool('project_directories').run({ project_id: PROJECT }, ctx)).structuredContent.pick_limit).toBe(200);
    expect(calls.map((call) => new URL(call.url).search)).toEqual(['?launch_type=starter', '']);
  });

  it('shows a directory under maintenance as locked, with the mark, the reason and the message', async () => {
    const base = example('listProjectDirectories');
    const locked = base.directories[2];
    locked.directory.under_maintenance = true;
    locked.reason = 'under_maintenance';
    locked.message = `${locked.directory.name} is temporarily turned off while we tune it. Include it again once it is back.`;
    const { ctx } = context([route('GET', /\/directories$/, () => json(base))]);
    const rows = out(await tool('project_directories').run({ project_id: PROJECT }, ctx)).structuredContent.directories;
    expect(rows[2]).toMatchObject({ state: 'locked', reason: 'under_maintenance', under_maintenance: true, message: locked.message });
    expect(rows.filter((row: { under_maintenance?: boolean }) => row.under_maintenance !== undefined)).toHaveLength(1);
  });

  it('shows a free-only directory to a product that is not free as locked, with the mark, the reason and the message', async () => {
    const base = example('listProjectDirectories');
    const locked = base.directories[2];
    locked.directory.free_only = true;
    locked.reason = 'free_only';
    locked.message = `${locked.directory.name} takes only free products (pricing_model free).`;
    const { ctx } = context([route('GET', /\/directories$/, () => json(base))]);
    const rows = out(await tool('project_directories').run({ project_id: PROJECT }, ctx)).structuredContent.directories;
    expect(rows[2]).toMatchObject({ state: 'locked', reason: 'free_only', free_only: true, message: locked.message });
    expect(rows.filter((row: { free_only?: boolean }) => row.free_only !== undefined)).toHaveLength(1);
  });

  it('passes on each row\'s organic traffic, 1-100 for the API\'s 100, without a url', async () => {
    const base = example('listProjectDirectories');
    base.directories[0].directory.monthly_organic_visits = 170000;
    base.directories[1].directory.monthly_organic_visits = 100;
    base.directories[2].directory.monthly_organic_visits = null;
    const { ctx } = context([route('GET', /\/directories$/, () => json(base))]);
    const rows = out(await tool('project_directories').run({ project_id: PROJECT }, ctx)).structuredContent.directories;
    expect(rows.map((row: { monthly_organic_visits?: number | string }) => row.monthly_organic_visits))
      .toEqual([170000, '1-100', undefined]);
    expect(rows.some((row: object) => 'url' in row)).toBe(false);
  });

  it('lists suggested, open and locked by default, counts every state, and pages', async () => {
    const base = example('listProjectDirectories');
    const row = base.directories[0];
    const states = ['listed', 'locked', 'excluded', 'suggested', 'open'];
    base.directories = Array.from({ length: 150 }, (_, index) => ({
      ...row,
      state: states[index % 5],
      directory: { ...row.directory, id: dir(index), name: `Directory ${index}` },
    }));
    const { ctx } = context([route('GET', /\/directories$/, () => json(base))]);
    const first = out(await tool('project_directories').run({ project_id: PROJECT }, ctx)).structuredContent;
    expect(first.counts).toEqual({ listed: 30, locked: 30, excluded: 30, suggested: 30, open: 30 });
    expect(first.pick_limit).toBe(base.limit);
    expect(first.directories).toHaveLength(50);
    expect(first.directories.every((item: { state: string }) => ['suggested', 'open', 'locked'].includes(item.state))).toBe(true);
    expect(first.next_offset).toBe(50);
    const last = out(await tool('project_directories').run({ project_id: PROJECT, offset: 50 }, ctx)).structuredContent;
    expect(last.directories).toHaveLength(40);
    expect(last.next_offset).toBeUndefined();
  });
});

describe('reports', () => {
  const ready = (overrides: Record<string, unknown> = {}) => ({ ...example('getReport'), status: 'ready', file_name: 'acme.pdf', format: 'pdf', ...overrides });
  const REPORT = 'rep_4QzX1m9Lr2Vb7Nc8Tk3HwP';

  it('points the remote server to the client page of a live project', async () => {
    const { ctx } = context(
      [route('GET', /\/reports\/rep_/, () => json(ready())), route('GET', /\/share_link$/, () => json(example('getShareLink')))],
      { mode: 'live', transport: 'http' },
    );
    const result = out(await tool('get_report').run({ report_id: REPORT }, ctx));
    expect(result.structuredContent).toMatchObject({ client_page: expect.stringMatching(/^https:/) });
  });

  it('saves a ready file on stdio under its format', async () => {
    const write = vi.fn(async (_dir: string | undefined, name: string, bytes: Uint8Array) => ({ path: `/tmp/${name}`, size: bytes.byteLength }));
    const files: LocalFiles = { read: vi.fn(), write };
    const { ctx } = context(
      [
        route('GET', /\/reports\/rep_[^/]+$/, () => json(ready({ file_name: 'acme.exe' }))),
        route('GET', /\/file$/, () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/pdf' } })),
      ],
      { files },
    );
    const result = out(await tool('save_report_file').run({ report_id: REPORT }, ctx));
    expect(result.structuredContent).toEqual({ saved: '/tmp/acme.pdf', bytes: 3 });
    expect(write).toHaveBeenCalledWith(undefined, 'acme.pdf', expect.any(Uint8Array));
  });

  it('never saves a report with logins, nor one that is not ready', async () => {
    const files: LocalFiles = { read: vi.fn(), write: vi.fn() };
    const logins = context([route('GET', /\/reports\/rep_/, () => json(ready({ include_logins: true })))], { files });
    const result = out(await tool('save_report_file').run({ report_id: REPORT }, logins.ctx));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('logins');
    expect(logins.calls).toHaveLength(1);
    const building = context([route('GET', /\/reports\/rep_/, () => json(ready({ status: 'building' })))], { files });
    expect(out(await tool('save_report_file').run({ report_id: REPORT }, building.ctx)).isError).toBe(true);
    expect(files.write).not.toHaveBeenCalled();
  });
});
