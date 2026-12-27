// preview_launch and add_directories of a personal session: what a request
// comes to, what blocks it, and that a submission goes out only for the very
// directories the person saw.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, textOf } from './helpers.js';
import { ACME, type Backend, failed, idOf, personalBackend, type Session, signIn } from './personalBackend.js';

const BEST = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Ginkgo', 'Hazel', 'Ironwood', 'Juniper'].map((name) => idOf(`${name} Index`));
const NEXT = ['Kapok', 'Larch', 'Maple', 'Nutmeg', 'Oak', 'Pine', 'Quince', 'Rowan', 'Spruce', 'Tamarack'].map((name) => idOf(`${name} Index`));
const APP = 'https://app.submitator.com/projects/11111111-2222-4333-8444-555555555555';

const open: Session[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const session of open.splice(0)) await session.client.close();
});

type Directories = 'auto' | { best: number } | { include: string[] };

async function person(backend: Backend, options: Parameters<typeof signIn>[1] = {}) {
  const session = await signIn(backend, options);
  open.push(session);
  const call = (name: string, args: Record<string, unknown>) => session.client.callTool({ name, arguments: { project_id: ACME, ...args } });
  return {
    ...session,
    call,
    async preview(directories: Directories, project_id = ACME): Promise<any> {
      const result = await call('preview_launch', { directories, project_id });
      expect(result.isError, textOf(result)).toBeFalsy();
      return result.structuredContent;
    },
    // As a model does it: the number and the code of its own preview.
    async add(directories: Directories, agreed: { would_submit?: number; preview_code?: string }) {
      return call('add_directories', { directories, confirm_selected: agreed.would_submit ?? 0, preview_code: agreed.preview_code ?? '' });
    },
  };
}

const row = (data: any, name: string) => data.directories.directories.find((item: any) => item.name === name);

describe('preview_launch', () => {
  it('"auto" takes every suggested directory', async () => {
    const { preview } = await person(personalBackend());
    const answer = await preview('auto');
    expect(answer).toMatchObject({ would_submit: 24, credits: { takes: 24, free: 46, left: 22 } });
    expect(answer.directories.map((item: any) => item.id)).toEqual([...BEST, ...NEXT, ...['Upas', 'Viburnum', 'Willow', 'Yew'].map((name) => idOf(`${name} Index`))]);
    expect(answer).not.toHaveProperty('more');
    expect(answer).not.toHaveProperty('already_listed');
    expect(answer).not.toHaveProperty('waits_for_dr');
    expect(answer).not.toHaveProperty('blocked');
  });

  it('{best: n} takes the n best of them, in the order of the list and not of the DR', async () => {
    const { preview } = await person(personalBackend());
    const answer = await preview({ best: 10 });
    expect(answer.directories.map((item: any) => item.id)).toEqual(BEST);
    expect(answer.next).toBe(
      `Show the user: 10 directories for Acme (https://acme.example), 10 of 46 free credits. If they agree, call add_directories with the same arguments, confirm_selected: 10 and preview_code: "${answer.preview_code}".`,
    );
    expect((await preview({ best: 1 })).next).toContain('Show the user: 1 directory for Acme (https://acme.example), 1 of 46 free credits.');
  });

  it('never takes more than the list offers, whatever n says', async () => {
    const { preview } = await person(personalBackend());
    expect((await preview({ best: 200 })).would_submit).toBe(24);
    const few = await person(personalBackend((data) => (data.directories.pick_limit = 7)));
    expect((await few.preview('auto')).would_submit).toBe(7);
    expect((await few.preview({ best: 10 })).would_submit).toBe(7);
    expect((await few.preview({ best: 3 })).would_submit).toBe(3);
  });

  it('{include} takes exactly the named ones, once each, suggested or open, and counts those on the project already', async () => {
    const { preview } = await person(personalBackend());
    const answer = await preview({
      include: [idOf('Clover Club'), idOf('Birch Index'), idOf('Amber Atlas'), idOf('Clover Club'), idOf('Ruby Row'), idOf('Birch Index')],
    });
    expect(answer).toMatchObject({ would_submit: 2, already_listed: 2, credits: { takes: 2, free: 46, left: 44 } });
    expect(answer.directories).toEqual([
      { id: idOf('Birch Index'), name: 'Birch Index', dr: 82, backlink: 'nofollow' },
      { id: idOf('Clover Club'), name: 'Clover Club', dr: 33, backlink: 'nofollow' },
    ]);
  });

  // The site's own dialog says all of these before a pick (pickerBadgeWarning).
  describe('says before the person agrees', () => {
    const conditional = (...names: string[]) => (data: any) => {
      for (const name of names) Object.assign(row(data, name), { backlink: 'dofollow', backlink_condition: 'badge' });
    };
    const nextOf = async (directories: Directories, change: (data: any) => void) => (await (await person(personalBackend(change))).preview(directories)).next;

    it('that a link will be nofollow, while the badge is not verified', async () => {
      const three = conditional('Birch Index', 'Cedar Index', 'Kapok Index');
      expect(await nextOf({ best: 10 }, three)).toContain(
        "10 of 46 free credits. 2 of them link dofollow only while their badge is on the site. The badge isn't verified yet, so they go out nofollow. If they agree,",
      );
      expect(await nextOf({ include: [idOf('Birch Index')] }, three)).toContain(
        "1 of 46 free credits. 1 of them links dofollow only while its badge is on the site. The badge isn't verified yet, so it goes out nofollow. If they agree,",
      );
      const verified = (data: any) => {
        three(data);
        data.project.project.badge = 'verified';
      };
      expect(await nextOf({ best: 10 }, verified)).not.toContain('nofollow');
      expect(await nextOf({ include: [idOf('Alder Index')] }, three)).not.toContain('nofollow');
    });

    it('that nothing starts while the project is paused or lacks its images', async () => {
      const waits = (data: any) => {
        data.project.project.needs_from_you.push(
          { code: 'add_images', message: 'Add a logo: submissions wait for it.', url: `${APP}/edit` },
          { code: 'resume', message: 'Submissions are paused: nothing starts until you resume them.', url: `${APP}/settings#actions` },
        );
      };
      expect(await nextOf({ best: 1 }, waits)).toContain(
        `1 of 46 free credits. Submissions are paused: nothing starts until you resume them. ${APP}/settings#actions Add a logo: submissions wait for it. ${APP}/edit If they agree,`,
      );
    });

    it('that fewer are suggested than they asked for, and where the others are', async () => {
      const others = ' Only 24 are suggested now. 5 more are open: project_directories has them, and include takes their ids. If they agree,';
      expect(await nextOf({ best: 40 }, () => {})).toContain(others);
      // "auto" can read as "all my credits", and here 22 of them stay free.
      expect(await nextOf('auto', () => {})).toContain(others);
      const noneOpen = (data: any) => {
        for (const item of data.directories.directories) if (item.state === 'open') item.state = 'listed';
      };
      expect(await nextOf({ best: 40 }, noneOpen)).toContain('24 of 46 free credits. Only 24 are suggested now. If they agree,');
      expect(await nextOf('auto', noneOpen)).toContain('24 of 46 free credits. If they agree,');
      // As many as asked for, or as the credits allow.
      expect(await nextOf({ best: 24 }, () => {})).not.toContain('Only');
      expect(await nextOf({ best: 40 }, (data) => (data.directories.pick_limit = 24))).not.toContain('Only');
    });
  });

  it('says how many wait for a higher Domain Rating, to the user too', async () => {
    const { preview } = await person(personalBackend());
    const answer = await preview({ include: [idOf('Lichen List'), idOf('Birch Index')] });
    expect(answer).toMatchObject({ would_submit: 2, waits_for_dr: 1 });
    expect(answer.next).toContain("2 of 46 free credits. 1 would go out later, once the project's Domain Rating is high enough. If they agree,");
  });

  it('names up to 50 directories and counts the rest', async () => {
    const backend = personalBackend((data) => {
      data.directories.directories = Array.from({ length: 180 }, (_, index) => ({
        id: idOf(`Numbered ${index}`),
        name: `Numbered ${index}`,
        url: `https://numbered-${index}.example`,
        state: 'suggested',
      }));
      Object.assign(data.directories, { credits: { total: 200, used: 0, held: 0, free: 200 }, pick_limit: 200 });
    });
    const answer = await (await person(backend)).preview('auto');
    expect(answer).toMatchObject({ would_submit: 180, more: 130 });
    expect(answer.directories).toHaveLength(50);
    expect(answer.directories[0]).toEqual({ id: idOf('Numbered 0'), name: 'Numbered 0' });
  });

  it('counts no credits on All Directories', async () => {
    const backend = personalBackend((data) => {
      data.directories.credits = { unlimited: true, used: 140, held: 60 };
      data.directories.pick_limit = 200;
    });
    const answer = await (await person(backend)).preview('auto');
    expect(answer).toMatchObject({ would_submit: 24, credits: { unlimited: true } });
    expect(answer.next).toContain('Show the user: 24 directories for Acme (https://acme.example), no credits counted (All Directories).');
  });

  describe('is blocked, with a sentence to act on,', () => {
    async function blocked(directories: Directories, change?: (data: any) => void) {
      const backend = personalBackend(change);
      const answer = await (await person(backend)).preview(directories);
      expect(answer).not.toHaveProperty('would_submit');
      expect(answer).not.toHaveProperty('preview_code');
      expect(answer).not.toHaveProperty('next');
      expect(backend.posted).toEqual([]);
      return answer;
    }

    it('by an id the list does not have', async () => {
      const answer = await blocked({ include: [idOf('Nowhere'), idOf('Birch Index'), idOf('Granite Guide'), idOf('Elsewhere')] });
      expect(answer.blocked).toBe(`Not in this project's directory list: ${idOf('Nowhere')}, ${idOf('Elsewhere')}. project_directories has the ids.`);
    });

    it('by locked directories, each reason once with the names it holds for', async () => {
      const lock = (data: any) => {
        Object.assign(row(data, 'Oak Index'), { state: 'locked', locked_by: ['badge'] });
        // A reason this version has never heard of, without a sentence.
        Object.assign(row(data, 'Elm Index'), { state: 'locked', locked_by: ['something_new'] });
      };
      const include = ['Oak Index', 'Granite Guide', 'Slate Shelf', 'Elm Index', 'Birch Index'].map(idOf);
      expect((await blocked({ include }, lock)).blocked.split('\n')).toEqual([
        'Locked for this project:',
        'Elm Index: something_new',
        'Oak Index, Granite Guide: Needs the Submitator badge on https://acme.example first. get_badge has the steps.',
        `Slate Shelf: Takes B2B products only. If yours is one, mark it: ${APP}/edit Needs the Submitator badge on https://acme.example first. get_badge has the steps.`,
      ]);
    });

    it('by a state this version has never heard of', async () => {
      const answer = await blocked({ include: [idOf('Elm Index')] }, (data) => (row(data, 'Elm Index').state = 'on_hold'));
      expect(answer.blocked).toBe('Locked for this project:\nElm Index: on_hold');
    });

    it('without a plan, in the words of the site and with its link', async () => {
      const without = (needs: unknown[]) => (data: any) => {
        delete data.directories.credits;
        delete data.project.project.credits;
        data.directories.pick_limit = 0;
        for (const item of data.directories.directories) if (item.state === 'suggested') item.state = 'open';
        data.project.project.needs_from_you = needs;
      };
      const need = { code: 'choose_plan', message: 'This project has no plan yet. Choose one to submit it.', url: 'https://app.submitator.com/payment' };
      const words = 'This project has no plan yet. Choose one to submit it. https://app.submitator.com/payment';
      for (const directories of ['auto', { best: 5 }, { include: [idOf('Birch Index')] }, { include: [idOf('Amber Atlas')] }] as Directories[]) {
        expect((await blocked(directories, without([need]))).blocked).toBe(words);
      }
      const paid = { code: 'activate_plan', message: 'You have a paid plan that no project uses yet.', url: 'https://app.submitator.com/' };
      expect((await blocked('auto', without([paid]))).blocked).toBe('You have a paid plan that no project uses yet. https://app.submitator.com/');
      expect((await blocked('auto', without([]))).blocked).toBe('This project has no active plan. Plans are on https://app.submitator.com.');
    });

    it('for an archived project, which the API refuses too', async () => {
      const answer = await blocked({ include: [idOf('Birch Index')] }, (data) => (data.project.project.status = 'archived'));
      expect(answer.blocked).toBe('This project is archived, so nothing is submitted for it.');
    });

    it('when there is nothing new', async () => {
      const listed = await blocked({ include: [idOf('Amber Atlas'), idOf('Ruby Row')] });
      expect(listed).toMatchObject({ blocked: 'Every directory in this request is taken: picked before, or marked in the project as already submitted. list_listings has the picked ones with their status. A rejected one can go out again only with RERUN on the results page.', already_listed: 2 });

      const none = (data: any) => {
        for (const item of data.directories.directories) if (item.state === 'suggested') item.state = 'open';
      };
      expect((await blocked('auto', none)).blocked).toBe('No directory is suggested for this project now, and 29 are open. project_directories has the open and locked ones, and include takes the ids of open ones.');
      const spent = (data: any) => {
        none(data);
        data.directories.credits = { total: 50, used: 30, held: 20, free: 0 };
        data.directories.pick_limit = 0;
      };
      expect((await blocked({ best: 10 }, spent)).blocked).toBe(
        'The project has no free credits left: of 50, 30 are used and 20 held by directories already picked. More credits are on https://app.submitator.com/backlinks.',
      );
    });

    it('by more directories than free credits, with both numbers', async () => {
      const answer = await blocked({ include: BEST.slice(0, 5) }, (data) => (data.directories.credits.free = 3));
      expect(answer.blocked).toBe('This takes 5 credits, and the project has 3 free. More credits are on https://app.submitator.com/backlinks.');
    });
  });

  describe('preview_code', () => {
    it('stands for the project and the set of new directories, not for how they were named', async () => {
      const { preview } = await person(personalBackend());
      const code = async (directories: Directories) => (await preview(directories)).preview_code;
      const best = await code({ best: 10 });
      expect(best).toMatch(/^[0-9a-f]{8}$/);
      expect(await code({ include: BEST })).toBe(best);
      expect(await code({ include: [...BEST].reverse().concat(BEST[0]!, idOf('Amber Atlas')) })).toBe(best);
      // The same number of others is another code.
      expect(await code({ include: NEXT })).not.toBe(best);
      expect(await code({ best: 9 })).not.toBe(best);
    });

    it('stays good when the list comes back in another order, as after a change of Domain Ratings', async () => {
      const backend = personalBackend();
      const { preview, add } = await person(backend);
      const request = { include: BEST };
      const agreed = await preview(request);
      backend.data.directories.directories.reverse();
      expect((await preview(request)).preview_code).toBe(agreed.preview_code);
      expect((await add(request, agreed)).isError).toBeFalsy();
    });

    it('differs for another project with the same directories', async () => {
      const other = 'prj_Other00000000000000000';
      const one = await (await person(personalBackend())).preview({ best: 10 });
      const two = await (await person(personalBackend((data) => (data.project.project.id = other)))).preview({ best: 10 }, other);
      expect(two).toMatchObject({ project: { id: other }, would_submit: 10 });
      expect(two.preview_code).not.toBe(one.preview_code);
    });

    it('goes stale when the project moves to a plan that counts credits', async () => {
      const backend = personalBackend();
      const { preview, add } = await person(backend);
      const counted = backend.data.directories.credits;
      backend.data.directories.credits = { unlimited: true, used: 140, held: 60 };
      const agreed = await preview({ best: 10 });
      expect(agreed.credits).toEqual({ unlimited: true });
      // The person agreed to ten directories that cost nothing.
      backend.data.directories.credits = counted;
      const result = await add({ best: 10 }, agreed);
      expect(textOf(result)).toMatch(/^Nothing submitted\. .*Call preview_launch with the same arguments/);
      expect(backend.posted).toEqual([]);
    });
  });
});

describe('add_directories', () => {
  it('posts the very ids of the preview, with their number', async () => {
    const backend = personalBackend();
    const { preview, add } = await person(backend);
    const request = { include: [idOf('Lichen List'), ...BEST.slice(0, 7), idOf('Amber Atlas')] };
    const result = await add(request, await preview(request));
    expect(result.isError, textOf(result)).toBeFalsy();
    expect(backend.posted).toEqual([{ directory_ids: [...BEST.slice(0, 7), idOf('Lichen List')], confirm_count: 8 }]);
    expect(result.structuredContent).toEqual({
      project: { id: ACME, name: 'Acme', url: 'https://acme.example' },
      added: 8,
      already_listed: 1,
      started: 5,
      // Two of these, and one that was in the queue before.
      waiting: 3,
      waiting_for_dr: 1,
      limit_reached: true,
      paused: false,
      pace: { per_day: 5 },
      credits: { total: 50, used: 3, held: 9, free: 38 },
      next: 'get_project has the progress counts, list_listings has each listing with its status.',
    });
    const post = backend.calls.find((request) => request.method === 'POST');
    expect(post?.url).toBe(`https://api.submitator.com/internal/mcp/projects/${ACME}/submissions`);
    // The endpoint knows no such header, and a write is never repeated for it.
    expect(post?.headers.get('idempotency-key')).toBeNull();
  });

  it('refuses another number or another code, says neither of the right ones, and sends nothing', async () => {
    const backend = personalBackend();
    const { preview, add } = await person(backend);
    const seen = await preview({ best: 10 });
    const others = await preview({ include: NEXT });
    for (const agreed of [
      { ...seen, would_submit: 9 },
      { ...seen, would_submit: 0 },
      { ...seen, preview_code: '' },
      { ...seen, preview_code: seen.preview_code.toUpperCase() + '0' },
      // The right number, and the code of ten others.
      { would_submit: 10, preview_code: others.preview_code },
    ]) {
      const result = await add({ best: 10 }, agreed);
      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/^Nothing submitted\. .*Call preview_launch with the same arguments/);
      expect(textOf(result)).not.toMatch(/\d/);
      expect(textOf(result)).not.toContain(seen.preview_code);
    }
    expect(backend.posted).toEqual([]);
  });

  it('refuses {best: 10} repeated after a success: the next ten are not what the person agreed to', async () => {
    const backend = personalBackend();
    const { preview, add } = await person(backend);
    const agreed = await preview({ best: 10 });
    expect((await add({ best: 10 }, agreed)).isError).toBeFalsy();
    const again = await add({ best: 10 }, agreed);
    expect(again.isError).toBe(true);
    expect(textOf(again)).toMatch(/^Nothing submitted\./);
    expect(backend.posted).toHaveLength(1);
    // The number would have passed: ten more are there to take.
    expect((await preview({ best: 10 })).would_submit).toBe(10);
  });

  it('refuses when the list changed between the preview and the call', async () => {
    const backend = personalBackend();
    const { preview, add } = await person(backend);
    const agreed = await preview({ best: 10 });
    Object.assign(row(backend.data, 'Birch Index'), { state: 'locked', locked_by: ['badge'] });
    expect(textOf(await add({ best: 10 }, agreed))).toMatch(/^Nothing submitted\. .*Either the list changed/);

    const include = { include: BEST.slice(4, 6) };
    const two = await preview(include);
    row(backend.data, 'Elm Index').state = 'listed';
    expect((await add(include, two)).isError).toBe(true);
    expect(backend.posted).toEqual([]);
  });

  it('answers a repeated list of ids without an error: they are on the project, and nothing is sent', async () => {
    const backend = personalBackend();
    const { preview, add } = await person(backend);
    const request = { include: BEST.slice(0, 3) };
    const agreed = await preview(request);
    await add(request, agreed);
    const again = await add(request, agreed);
    expect(again.isError).toBeFalsy();
    expect(again.structuredContent).toEqual({
      project: { id: ACME, name: 'Acme', url: 'https://acme.example' },
      added: 0,
      already_listed: 3,
      credits: { total: 50, used: 3, held: 4, free: 43 },
      note: 'Every directory in this request is taken: picked before, or marked in the project as already submitted. list_listings has the picked ones with their status. A rejected one can go out again only with RERUN on the results page. Nothing was sent.',
    });
    expect(backend.posted).toHaveLength(1);
  });

  it('counts what a faster call added in the meantime as already listed', async () => {
    const backend = personalBackend();
    const { preview, add } = await person(backend);
    const request = { include: [...BEST.slice(0, 3), idOf('Amber Atlas')] };
    const agreed = await preview(request);
    backend.answer = (sent) => {
      if (sent.method === 'POST') for (const name of ['Alder Index', 'Birch Index', 'Cedar Index']) row(backend.data, name).state = 'listed';
      return undefined;
    };
    const result = await add(request, agreed);
    expect(result.isError, textOf(result)).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ added: 0, already_listed: 4 });
  });

  it('answers "auto" repeated after it took all the credits the same way, and says that an earlier call may be why', async () => {
    const backend = personalBackend((data) => {
      Object.assign(data.directories, { credits: { total: 50, used: 3, held: 23, free: 24 }, pick_limit: 24 });
    });
    const { preview, add } = await person(backend);
    const agreed = await preview('auto');
    expect(agreed).toMatchObject({ would_submit: 24, credits: { takes: 24, free: 24, left: 0 } });
    expect((await add('auto', agreed)).structuredContent).toMatchObject({ added: 24, credits: { free: 0 } });
    const again = await add('auto', agreed);
    expect(again.isError).toBeFalsy();
    const spent =
      'The project has no free credits left: of 50, 3 are used and 47 held by directories already picked. More credits are on https://app.submitator.com/backlinks. Nothing was sent.';
    expect(again.structuredContent).toMatchObject({
      added: 0,
      note: `${spent} An earlier call may have gone through: list_listings shows what is on the project.`,
    });
    expect(backend.posted).toHaveLength(1);
    // Nobody agreed to a number, so there was no such call.
    expect((await add('auto', {})).structuredContent).toMatchObject({ added: 0, note: spent });
  });

  it('refuses what a preview calls blocked, in the same words', async () => {
    const backend = personalBackend((data) => (data.directories.credits.free = 3));
    const { preview, add } = await person(backend);
    for (const request of [{ include: [idOf('Nowhere')] }, { include: [idOf('Granite Guide')] }, { include: BEST.slice(0, 5) }]) {
      const { blocked } = await preview(request);
      const result = await add(request, { would_submit: 5, preview_code: 'anything' });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe(`Nothing submitted. ${blocked}`);
    }
    expect(backend.posted).toEqual([]);
  });

  it('passes the refusal of the API on as it is worded', async () => {
    const backend = personalBackend();
    const { preview, add } = await person(backend);
    const agreed = await preview({ best: 2 });
    const words = 'The number of new directories is not the one you agreed to. Nothing was submitted.';
    backend.answer = (request) => (request.method === 'POST' ? failed(409, 'count_changed', words) : undefined);
    const changed = await add({ best: 2 }, agreed);
    expect(changed.isError).toBe(true);
    expect(textOf(changed)).toBe(`count_changed (HTTP 409): ${words}\nRequest id: req-from-the-api`);
  });

  it('never repeats a submission whose answer got lost, and says where to look', async () => {
    const backend = personalBackend();
    const { preview, add } = await person(backend);
    const agreed = await preview({ best: 2 });
    for (const lost of [
      () => Promise.reject(new TypeError('fetch failed')),
      () => new Response('<html>Bad gateway</html>', { status: 502 }),
      // Accepted, and then the answer breaks off or is not the API's.
      () => new Response(new ReadableStream({ start: (body) => body.error(new TypeError('terminated')) }), { status: 202 }),
      () => new Response('<html>ok</html>', { status: 202 }),
    ]) {
      backend.posted.length = 0;
      backend.answer = (request) => (request.method === 'POST' ? lost() : undefined);
      const result = await add({ best: 2 }, agreed);
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('\nlist_listings shows whether the directories were added.');
      expect(backend.posted).toHaveLength(1);
    }
  });

  it('says what keeps the added ones from going out', async () => {
    const resume = { code: 'resume', message: 'Submissions are paused: nothing starts until you resume them.', url: `${APP}/settings#actions` };
    const images = { code: 'add_images', message: 'Add a logo: submissions wait for it.', url: `${APP}/edit` };
    const backend = personalBackend((data) => data.project.project.needs_from_you.push(images, resume));
    const { preview, add } = await person(backend);
    const result = await add({ best: 2 }, await preview({ best: 2 }));
    expect((result.structuredContent as any).next.split('\n')).toEqual([
      `Submissions are paused: nothing starts until you resume them. ${APP}/settings#actions`,
      `Add a logo: submissions wait for it. ${APP}/edit`,
      'get_project has the progress counts, list_listings has each listing with its status.',
    ]);
  });

  // Both lists have these two tools under the same names, and a client can
  // hold the agency's for hours. Its arguments that leave directories out are
  // refused, never dropped.
  it("refuses the agency's arguments instead of submitting without them", async () => {
    const backend = personalBackend();
    const { call, preview } = await person(backend);
    const agreed = await preview({ best: 2 });
    const reads = backend.calls.length;
    const agreement = { confirm_selected: agreed.would_submit, preview_code: agreed.preview_code };
    const FORMS = 'directories: send "auto", {best: 1 to 200} or {include: [1 to 200 directory ids]}';
    for (const [name, args, why] of [
      ['preview_launch', { directories: 'auto', excluded_directories: [BEST[0]] }, 'Unrecognized key: "excluded_directories"'],
      ['preview_launch', { directories: 'auto', launch_type: 'starter' }, 'Unrecognized key: "launch_type"'],
      ['preview_launch', { directories: { exclude: [BEST[0]] } }, FORMS],
      ['preview_launch', {}, FORMS],
      ['add_directories', { directories: { best: 2 }, excluded_directories: [BEST[0]], ...agreement }, 'Unrecognized key: "excluded_directories"'],
      ['add_directories', { directories: { best: 2 }, launch_type: 'starter', ...agreement }, 'Unrecognized key: "launch_type"'],
      ['add_directories', { directories: { best: 2, exclude: [BEST[0]] }, ...agreement }, 'Unrecognized key: "exclude"'],
      ['add_directories', { directories: { include: BEST.slice(0, 2), exclude: [BEST[0]] }, ...agreement }, 'Unrecognized key: "exclude"'],
      ['add_directories', { directories: { best: 2 }, confirm_selected: agreed.would_submit }, 'preview_code'],
      ['add_directories', { directories: { best: 201 }, ...agreement }, 'directories.best: Too big'],
      ['add_directories', { directories: { include: [] }, ...agreement }, 'directories.include: Too small'],
    ] as const) {
      const result = await call(name, args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(textOf(result)).toContain(why);
    }
    expect(backend.calls).toHaveLength(reads);
  });
});

describe('the question before a submission', () => {
  const QUESTION = 'Submit Acme (https://acme.example) to 10 directories? This takes 10 of your 46 free credits.';

  it('goes to the person where the client can show it, and a yes submits once', async () => {
    const backend = personalBackend();
    const { preview, add, questions } = await person(backend, { say: 'yes' });
    const result = await add({ best: 10 }, await preview({ best: 10 }));
    expect(result.isError, textOf(result)).toBeFalsy();
    expect(questions).toEqual([QUESTION]);
    expect(backend.posted).toEqual([{ directory_ids: BEST, confirm_count: 10 }]);
  });

  it.each(['no', 'dismiss'] as const)('sends nothing when the person says %s', async (say) => {
    const backend = personalBackend();
    const { preview, add, questions } = await person(backend, { say });
    const result = await add({ best: 10 }, await preview({ best: 10 }));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('Not done: the user did not confirm it. Nothing was submitted and nothing was spent.');
    expect(questions).toEqual([QUESTION]);
    expect(backend.posted).toEqual([]);
  });

  it('comes only after the number and the code fit', async () => {
    const { preview, add, questions } = await person(personalBackend(), { say: 'yes' });
    await add({ best: 10 }, { ...(await preview({ best: 10 })), would_submit: 9 });
    expect(questions).toEqual([]);
  });

  it('says so when no credits are counted, when some go out later, and when a link will be nofollow', async () => {
    const backend = personalBackend((data) => {
      data.directories.credits = { unlimited: true, used: 140, held: 60 };
      row(data, 'Dogwood Index').backlink_condition = 'badge';
    });
    const { preview, add, questions } = await person(backend, { say: 'yes' });
    for (const names of [['Birch Index'], ['Lichen List', 'Cedar Index'], ['Dogwood Index']]) {
      const request = { include: names.map(idOf) };
      await add(request, await preview(request));
    }
    expect(questions).toEqual([
      'Submit Acme (https://acme.example) to 1 directory? This project is on All Directories, so no credits are counted.',
      "Submit Acme (https://acme.example) to 2 directories? This project is on All Directories, so no credits are counted. 1 would go out later, once the project's Domain Rating is high enough.",
      "Submit Acme (https://acme.example) to 1 directory? This project is on All Directories, so no credits are counted. 1 of them links dofollow only while its badge is on the site. The badge isn't verified yet, so it goes out nofollow.",
    ]);
  });

  // What the description says of each protocol: only a 2026 client declares
  // on every request that it can ask.
  it('is never put to a 2025 client, and its number and code still stand in the way', async () => {
    const backend = personalBackend();
    const { preview, add, questions } = await person(backend, { say: 'no', protocol: '2025' });
    const agreed = await preview({ best: 10 });
    expect((await add({ best: 10 }, { ...agreed, would_submit: 9 })).isError).toBe(true);
    expect((await add({ best: 10 }, agreed)).isError).toBeFalsy();
    expect(questions).toEqual([]);
    expect(backend.posted).toHaveLength(1);
  });

  it('comes before the write that a read-only connection is then refused', async () => {
    const backend = personalBackend(undefined, (request) =>
      request.method === 'POST' ? failed(403, 'permission_denied', 'This connection is read only.') : undefined,
    );
    const { preview, add } = await person(backend, { say: 'yes' });
    const result = await add({ best: 2 }, await preview({ best: 2 }));
    expect(textOf(result)).toBe('permission_denied (HTTP 403): This connection is read only.\nRequest id: req-from-the-api');
  });
});

describe('when the API cannot be read', () => {
  it('preview and add pass its error on, from either of the two reads', async () => {
    for (const ending of [/\/projects\/prj_\w+$/, /\/directories$/]) {
      const backend = personalBackend(undefined, (request) => (ending.test(request.url) ? failed(404, 'not_found', 'No project in this account.') : undefined));
      const { call } = await person(backend);
      for (const name of ['preview_launch', 'add_directories']) {
        const result = await call(name, { directories: 'auto', ...(name === 'add_directories' ? { confirm_selected: 1, preview_code: 'x' } : {}) });
        expect(result.isError).toBe(true);
        expect(textOf(result)).toMatch(/^not_found \(HTTP 404\): No project in this account\./);
      }
      expect(backend.posted).toEqual([]);
    }
  });

  // The host ends a call at 60 seconds: a submission that starts after 50
  // could go out with nobody left to hear about it.
  it('a submission does not start once the call has used up its 50 seconds', async () => {
    const backend = personalBackend();
    const { preview, add } = await person(backend);
    const agreed = await preview({ best: 2 });
    let clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    backend.answer = () => {
      clock += 25_000;
      return undefined;
    };
    const result = await add({ best: 2 }, agreed);
    expect(textOf(result)).toMatch(/^timeout: The Submitator API did not answer in time\./);
    expect(backend.posted).toEqual([]);
  });

  it('reads are tried again after a short outage', async () => {
    let down = 1;
    const backend = personalBackend(undefined, () => (down-- > 0 ? json({}, 503, { 'retry-after': '0' }) : undefined));
    const { preview } = await person(backend);
    expect((await preview({ best: 1 })).would_submit).toBe(1);
  });
});
