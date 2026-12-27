// project_directories and list_listings of a personal session. The API sends
// both whole, so what a page holds, and how large it gets, is decided here.
import { afterEach, describe, expect, it } from 'vitest';
import { textOf } from './helpers.js';
import { ACME, type Backend, idOf, personalBackend, type Session, signIn } from './personalBackend.js';

const open: Session[] = [];
afterEach(async () => {
  for (const session of open.splice(0)) await session.client.close();
});

async function person(backend: Backend) {
  const session = await signIn(backend);
  open.push(session);
  return async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
    const result = await session.client.callTool({ name, arguments: { project_id: ACME, ...args } });
    expect(result.isError, textOf(result)).toBeFalsy();
    // Both copies count: the text and the structured content. Ids and links
    // are dense, down to 2.5 characters a token in rows of the real API.
    const tokens = (textOf(result).length + JSON.stringify(result.structuredContent).length) / 2.5;
    expect(tokens, name).toBeLessThan(8000);
    return result.structuredContent;
  };
}

const names = (answer: any): string[] => answer.directories.map((item: any) => item.name);

describe('project_directories', () => {
  it('shows suggested, open and locked ones unless asked otherwise, in the order of the API', async () => {
    const call = await person(personalBackend());
    const all = await call('project_directories');
    expect(names(all).slice(0, 2)).toEqual(['Alder Index', 'Birch Index']);
    expect(names(all).slice(24)).toEqual([
      'Granite Guide',
      'Lichen List',
      'Basalt Base',
      'Moss Weekly',
      'Slate Shelf',
      'Fern Board',
      'Marble Mart',
      'Clover Club',
      'Reed Room',
    ]);
    expect(all).not.toHaveProperty('next_offset');
    expect(names(await call('project_directories', { states: ['listed'] }))).toEqual(['Amber Atlas', 'Coral Corner', 'Jade Journal', 'Opal Office', 'Ruby Row']);
    expect(names(await call('project_directories', { states: ['open', 'listed'], min_dr: 57 }))).toEqual(['Lichen List', 'Amber Atlas', 'Coral Corner', 'Moss Weekly']);
  });

  it('ignores launch_type, which only an agency has', async () => {
    const backend = personalBackend();
    const call = await person(backend);
    const plain = await call('project_directories');
    expect(await call('project_directories', { launch_type: 'starter' })).toEqual(plain);
    expect(backend.calls.filter((request) => new URL(request.url).search !== '')).toEqual([]);
  });

  it('keeps what a choice needs of each row', async () => {
    const call = await person(personalBackend());
    const rows = (await call('project_directories')).directories;
    const row = (name: string) => rows.find((item: any) => item.name === name);
    expect(row('Granite Guide')).toEqual({
      id: idOf('Granite Guide'),
      name: 'Granite Guide',
      url: 'https://granite-guide.example',
      dr: 76,
      monthly_organic_visits: 8200,
      topic: 'ai_tools',
      backlink: 'dofollow',
      backlink_condition: 'badge',
      state: 'locked',
      locked_by: ['badge'],
    });
    expect(row('Lichen List')).toMatchObject({ state: 'open', min_project_dr: 40, waits_for_dr: true });
    expect(row('Moss Weekly')).toMatchObject({ kind: 'article' });
    expect(row('Fern Board')).toMatchObject({ outdated: true });
    // 100 is the API's "between 1 and 100", as for the agency's tools.
    expect(row('Clover Club')).toMatchObject({ monthly_organic_visits: '1-100' });
    expect(row('Reed Room')).toEqual({ id: idOf('Reed Room'), name: 'Reed Room', url: 'https://reed-room.example', state: 'open' });
  });

  it('counts the whole list by state, whatever the filters', async () => {
    const call = await person(personalBackend());
    const counts = { suggested: 24, open: 5, locked: 4, listed: 5 };
    expect((await call('project_directories')).counts).toEqual(counts);
    expect((await call('project_directories', { states: ['listed'], q: 'amber', limit: 1 })).counts).toEqual(counts);
  });

  // A state without a number reads as a state left out.
  it('counts a state that has no directory as 0', async () => {
    const call = await person(personalBackend((data) => (data.directories.directories = data.directories.directories.filter((item: any) => item.state === 'open'))));
    expect((await call('project_directories')).counts).toEqual({ suggested: 0, open: 5, locked: 0, listed: 0 });
  });

  // "Is Amber Atlas free for us?": an empty answer would read as "no such directory".
  it('a name finds the listed ones too, unless the states are named', async () => {
    const call = await person(personalBackend());
    expect((await call('project_directories', { q: 'amber' })).directories).toMatchObject([{ name: 'Amber Atlas', state: 'listed' }]);
    expect(names(await call('project_directories', { q: 'amber', states: ['suggested', 'open'] }))).toEqual([]);
  });

  it('finds a part of a name in any case, and answers an empty list when nothing fits', async () => {
    const call = await person(personalBackend());
    expect(names(await call('project_directories', { q: 'INDEX', min_dr: 77 }))).toEqual(['Birch Index', 'Cedar Index', 'Dogwood Index']);
    expect(names(await call('project_directories', { q: 'lI' }))).toEqual(['Lichen List']);
    const none = await call('project_directories', { q: 'no such name' });
    expect(none.directories).toEqual([]);
    expect(none).not.toHaveProperty('locks');
    expect(none).not.toHaveProperty('next_offset');
  });

  it('a directory without a Domain Rating passes no min_dr but 0', async () => {
    const call = await person(personalBackend());
    expect(names(await call('project_directories', { q: 'reed', min_dr: 0 }))).toEqual(['Reed Room']);
    expect(names(await call('project_directories', { q: 'reed', min_dr: 1 }))).toEqual([]);
  });

  it('explains the locks of this page only', async () => {
    const call = await person(personalBackend());
    expect(Object.keys((await call('project_directories')).locks).sort()).toEqual(['b2b_only', 'badge', 'competitors', 'paid']);
    const page = await call('project_directories', { states: ['locked'], limit: 2 });
    expect(names(page)).toEqual(['Granite Guide', 'Basalt Base']);
    expect(page.locks).toEqual({
      badge: 'Needs the Submitator badge on https://acme.example first. get_badge has the steps.',
      competitors: 'Asks for your competitors. Add at least one: https://app.submitator.com/projects/11111111-2222-4333-8444-555555555555/edit',
    });
    expect(await call('project_directories', { states: ['open'] })).not.toHaveProperty('locks');
  });

  it('leaves the credits out when the project has no active plan', async () => {
    const call = await person(personalBackend((data) => delete data.directories.credits));
    expect(await call('project_directories')).not.toHaveProperty('credits');
  });
});

describe('list_listings', () => {
  const shown = (answer: any): string[] => answer.listings.map((item: any) => item.directory);

  it('lists every status by default, in the order of the API, with the link that status has', async () => {
    const call = await person(personalBackend());
    const all = await call('list_listings');
    expect(shown(all)).toEqual(['Amber Atlas', 'Coral Corner', 'Jade Journal', 'Opal Office', 'Ruby Row']);
    expect(all.listings[2]).toEqual({
      directory: 'Jade Journal',
      directory_id: idOf('Jade Journal'),
      dr: 46,
      status: 'submitted',
      result_url: 'https://jade-journal.example/thank-you',
      submitted_at: '2026-12-10T10:00:00Z',
    });
    expect(all.listings[4]).toMatchObject({ status: 'rejected', note: 'Rejected by directory' });
  });

  it('takes a status in any case, with underscores for spaces', async () => {
    const call = await person(personalBackend((data) => (data.listings.listings[3].status = 'badge not installed')));
    expect(shown(await call('list_listings', { status: ' Confirmed ' }))).toEqual(['Amber Atlas', 'Coral Corner']);
    expect(shown(await call('list_listings', { status: 'rejected', q: 'ruby' }))).toEqual(['Ruby Row']);
    expect(shown(await call('list_listings', { status: 'badge_not_installed' }))).toEqual(['Opal Office']);
  });

  it('takes a status exactly as the counts have it, underscores included', async () => {
    const call = await person(
      personalBackend((data) => {
        data.listings.listings[3].status = 'on_hold';
        data.listings.counts = { confirmed: 2, submitted: 1, on_hold: 1, rejected: 1 };
      }),
    );
    expect(shown(await call('list_listings', { status: 'on_hold' }))).toEqual(['Opal Office']);
    expect(await call('list_listings', { status: 'constructor' })).toMatchObject({ note: expect.stringContaining('is "constructor". There are: confirmed, submitted, on_hold, rejected.') });
  });

  // "Which of my listings are live?" is what people ask, and the agency's list
  // has both words.
  it('reads live as confirmed and not_accepted as rejected', async () => {
    const call = await person(personalBackend());
    const live = await call('list_listings', { status: 'live' });
    expect(shown(live)).toEqual(['Amber Atlas', 'Coral Corner']);
    expect(live).not.toHaveProperty('note');
    expect(shown(await call('list_listings', { status: 'not_accepted' }))).toEqual(['Ruby Row']);
  });

  it('says which statuses there are when none of the listings has the one asked for', async () => {
    const call = await person(personalBackend());
    expect(await call('list_listings', { status: 'published' })).toEqual({
      project: ACME,
      counts: { confirmed: 2, submitted: 1, queued: 1, rejected: 1 },
      listings: [],
      note: 'No listing of this project is "published". There are: confirmed, submitted, queued, rejected.',
    });
    expect(await call('list_listings', { status: 'confirmed', q: 'nowhere' })).not.toHaveProperty('note');
  });

  it('says so when the project has no listings at all', async () => {
    const call = await person(personalBackend((data) => Object.assign(data.listings, { counts: {}, listings: [] })));
    expect(await call('list_listings', { status: 'live' })).toMatchObject({ listings: [], note: 'This project has no listings yet.' });
    expect(await call('list_listings')).toMatchObject({ listings: [], note: 'This project has no listings yet.' });
  });

  it('passes a status this version has never heard of on as it is', async () => {
    const call = await person(
      personalBackend((data) => {
        data.listings.listings[3].status = 'on its way';
        data.listings.counts = { confirmed: 2, submitted: 1, 'on its way': 1, rejected: 1 };
      }),
    );
    const answer = await call('list_listings', { status: 'on its way' });
    expect(shown(answer)).toEqual(['Opal Office']);
    expect(answer.counts).toMatchObject({ 'on its way': 1 });
  });

  it('finds a part of a directory name in any case', async () => {
    const call = await person(personalBackend());
    expect(shown(await call('list_listings', { q: 'cORNer' }))).toEqual(['Coral Corner']);
  });

  // A client can hold the agency's list, where these ask for one listing or
  // another page. Dropped, they would be answered with other listings.
  it.each([
    ['directory', idOf('Ruby Row')],
    ['listing_id', 'lst_4QzX1m9Lr2Vb7Nc8Tk3HwP'],
    ['cursor', 'abc'],
  ])("refuses the agency's %s", async (name, value) => {
    const backend = personalBackend();
    const session = await signIn(backend);
    open.push(session);
    const result = await session.client.callTool({ name: 'list_listings', arguments: { project_id: ACME, [name]: value } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(`Unrecognized key: "${name}"`);
    expect(backend.calls).toEqual([]);
  });
});

describe('a list much longer than a page', () => {
  const MANY = 500;
  const long = personalBackend((data) => {
    data.directories.directories = Array.from({ length: MANY }, (_, index) => ({
      id: idOf(`Long${index}`),
      name: `Directory number ${index} with quite a long name for a directory`,
      url: `https://directory-number-${index}-with-quite-a-long-name.example/startups`,
      domain_rating: 60,
      monthly_organic_visits: 12_345,
      backlink: 'dofollow',
      backlink_condition: 'badge',
      state: 'locked',
      locked_by: ['badge', 'competitors', 'b2b_only', 'paid'],
      min_project_dr: 20,
    }));
    data.listings.listings = Array.from({ length: MANY }, (_, index) => ({
      directory: `Directory number ${index} with quite a long name for a directory`,
      directory_id: idOf(`Long${index}`),
      domain_rating: 60,
      status: index % 2 ? 'confirmed' : 'rejected',
      note: `The directory says: "${'a reason in its own words, '.repeat(index % 7)}"`,
      live_url: `https://directory-number-${index}-with-quite-a-long-name.example/startups/acme`,
      submitted_at: '2026-12-01T10:00:00Z',
      confirmed_at: '2026-12-03T08:00:00Z',
    }));
  });

  it.each([
    ['project_directories', 'directories', 'id'],
    ['list_listings', 'listings', 'directory_id'],
  ])('%s: every page stays under 8,000 tokens, and next_offset reaches each row once', async (tool, rows, id) => {
    const call = await person(long);
    const seen: string[] = [];
    let offset: number | undefined = 0;
    let pages = 0;
    while (offset !== undefined) {
      const page: any = await call(tool, { offset, limit: 100 });
      expect(page[rows].length).toBeGreaterThan(0);
      expect(page[rows].length).toBeLessThanOrEqual(100);
      seen.push(...page[rows].map((row: any) => row[id]));
      offset = page.next_offset;
      pages += 1;
    }
    expect(seen).toEqual(Array.from({ length: MANY }, (_, index) => idOf(`Long${index}`)));
    expect(pages).toBeLessThan(40);
  });

  it('a page has 50 rows by default, and an offset past the end an empty one', async () => {
    const call = await person(personalBackend((data) => data.directories.directories.push(...Array.from({ length: 60 }, (_, index) => ({ id: idOf(`More${index}`), name: `More ${index}`, url: 'https://more.example', state: 'open' })))));
    const page = await call('project_directories');
    expect(page.directories).toHaveLength(50);
    expect(page.next_offset).toBe(50);
    const past = await call('project_directories', { offset: 5000 });
    expect(past.directories).toEqual([]);
    expect(past).not.toHaveProperty('next_offset');
  });

  it('a row larger than a page still comes, alone', async () => {
    const call = await person(personalBackend((data) => (data.listings.listings[0].note = 'word '.repeat(1850))));
    const page = await call('list_listings');
    expect(page.listings).toHaveLength(1);
    expect(page.next_offset).toBe(1);
  });
});
