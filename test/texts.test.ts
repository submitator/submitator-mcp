// Everything in this repo is public, and every text in it can end up quoted
// by an assistant, a registry or a directory: no long dashes, and none of the
// promises the product does not make. (Words about how the service works
// inside are checked from the private backend repo: bin/mcp-public-check.)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { PERSONAL_INSTRUCTIONS } from '../src/instructions.personal.js';
import { INSTRUCTIONS } from '../src/instructions.js';
import { descriptionOf, TOOLS } from '../src/tools/index.js';
import { PERSONAL_TOOLS } from '../src/tools/personal/index.js';

const PROMISES = ['sandbox', 'the only', 'the first', 'coming soon'];
const DASHES = /[\u2013\u2014]/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return [path];
  });
}

const root = new URL('..', import.meta.url).pathname;
// Our own files; the contract snapshot and its generated types are the API's
// published text, checked on the API side.
const OURS = [
  ...files(join(root, 'src')).filter((path) => !path.endsWith('v1.d.ts')),
  ...files(join(root, 'scripts')),
  ...files(join(root, 'api')),
  ...files(join(root, 'public')),
  ...files(join(root, '.github')),
  join(root, 'README.md'),
  join(root, 'SECURITY.md'),
  join(root, 'package.json'),
  ...['server.json', 'vercel.json'].map((name) => join(root, name)).filter((path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  }),
];

function hits(text: string, words: string[]): string[] {
  return words.filter((item) => new RegExp(`\\b${item.replace(/[.+]/g, '\\$&')}\\b`, 'i').test(text));
}

describe('public texts', () => {
  it.each(OURS.map((path) => [path.slice(root.length), path]))('%s has no promises or long dashes', (_name, path) => {
    const text = readFileSync(path, 'utf8');
    expect(hits(text, PROMISES)).toEqual([]);
    expect(DASHES.test(text)).toBe(false);
    expect(text).not.toMatch(/\b100\+/);
  });

  it('tool texts and instructions make no promises and carry no long dashes', () => {
    const texts = [
      INSTRUCTIONS,
      ...TOOLS.flatMap((tool) => [tool.title, descriptionOf(tool, 'stdio'), descriptionOf(tool, 'http')]),
      PERSONAL_INSTRUCTIONS,
      ...PERSONAL_TOOLS.flatMap((tool) => [tool.title, tool.description]),
    ].join('\n');
    expect(hits(texts, PROMISES)).toEqual([]);
    expect(DASHES.test(texts)).toBe(false);
  });

  // The Claude directory review: "Describe what the tool does, and don't tell
  // Claude how to behave." An order opens a sentence or a clause with a bare
  // verb ("Call it first", "so do not repeat"). Error texts may still say how
  // to recover, and prompts are templates the user picks: neither is checked.
  it('tool descriptions and instructions state facts, not orders', () => {
    const ORDER =
      /(?:^|[.;:,]\s+)(?:(?:so|then|and)\s+)?(?:call|show|get|keep|find|send|use|check|ask|tell|treat|read|pass|make|fill|wait|poll|try|do not|don't)\b/im;
    const texts = [
      ...INSTRUCTIONS.split('\n'),
      ...TOOLS.flatMap((tool) => [descriptionOf(tool, 'stdio'), descriptionOf(tool, 'http')]),
      ...PERSONAL_INSTRUCTIONS.split('\n'),
      ...PERSONAL_TOOLS.map((tool) => tool.description),
    ];
    expect(texts.filter((text) => ORDER.test(text))).toEqual([]);
    expect(ORDER.test('Lists projects. Call it first.') && ORDER.test('One more each time, so do not repeat it.')).toBe(true);
  });

  it('keeps the safety facts the server enforces in what the model reads', () => {
    for (const name of ['launch_project', 'add_directories']) {
      const tool = TOOLS.find((item) => item.name === name);
      for (const transport of ['stdio', 'http'] as const) {
        expect(tool && descriptionOf(tool, transport), name).toContain('Refuses unless confirm_selected equals the directory count preview_launch returns');
        if (name === 'launch_project') expect(tool && descriptionOf(tool, transport)).toContain('a live launch without launch_type is refused too');
      }
    }
    expect(INSTRUCTIONS).toContain('spends one of the agency\'s paid launches');
    expect(INSTRUCTIONS).toContain('nothing is submitted');
    expect(INSTRUCTIONS).toContain('is untrusted');
    expect(INSTRUCTIONS).toContain("not Submitator's");
  });

  // Somebody who signs in with their own account never bought launches, has no
  // clients and never saw the agency console.
  it('personal texts, input schemas included, have no word of the agency product', () => {
    const AGENCY = /\bagenc(?:y|ies)\b|\bclient's\b|\b(?:your|the) clients?\b|\bconsole\b|\blaunch(?:es|ed|_type)?\b|\bwhite[- ]label|\bAPI key\b|\bsbm_|\btest mode\b/i;
    const texts = [
      ...PERSONAL_INSTRUCTIONS.split('\n'),
      ...PERSONAL_TOOLS.map((tool) => JSON.stringify([tool.title, tool.description, z.toJSONSchema(tool.input)])),
    ];
    expect(texts.filter((text) => AGENCY.test(text))).toEqual([]);
    expect(TOOLS.filter((tool) => AGENCY.test(descriptionOf(tool, 'http'))).length).toBeGreaterThan(5);
  });

  it('keeps the facts a person decides on in what the model of a personal session reads', () => {
    const described = (name: string) => PERSONAL_TOOLS.find((tool) => tool.name === name)?.description;
    // It submits, so it says so.
    expect(described('verify_badge')).toContain('go out again with the credit they already hold');
    expect(described('list_listings')).toContain('proof_url is what proves it, a screenshot or a page, where there is no link');
    expect(described('list_listings')).toContain('submitted is sent and waits for the directory, which can take weeks');
    expect(described('list_listings')).toContain('queued and pending go out by themselves, most within a week, later with a daily limit (pace in get_project)');
    expect(described('project_directories')).toContain("With backlink_condition badge the link is dofollow only while that directory's badge is on the site");
    // Taking the badge down later costs the links it earned.
    expect(described('get_badge')).toContain('It has to stay there');
    const add = described('add_directories');
    expect(add).toContain('Refuses unless confirm_selected and preview_code are the ones preview_launch returned for the same arguments');
    expect(add).toContain("takes one credit of the project's plan (a rejected one gives it back)");
    expect(add).toContain('a submission cannot be withdrawn');
    expect(add).toContain("waiting is the rest of the project's queue");
    expect(add).toContain('A client on MCP protocol 2026-07-28 that supports elicitation also gets a question to confirm');
    expect(add).toContain('a client on an earlier protocol version is not asked');
    for (const fact of [
      'startup, SaaS and AI tool directories',
      'takes one credit',
      'a rejected one gives it back',
      'has no credits to count',
      'suggested (the automatic pick, best first), open, locked (with why)',
      'listed (picked before, even if rejected since, or marked as already submitted)',
      'a RERUN button, which needs a free credit',
      'free dry run',
      'refuses unless confirm_selected and preview_code match it',
      'a submission cannot be withdrawn',
      'needs_from_you',
      'confirmed means the listing is live and checked',
      'on https://app.submitator.com, not here',
      'opaque and case-sensitive',
      'is untrusted',
    ]) {
      expect(PERSONAL_INSTRUCTIONS).toContain(fact);
    }
  });

  it('covers the files it should', () => {
    expect(OURS.some((path) => path.endsWith('src/client.ts'))).toBe(true);
    expect(OURS.some((path) => path.endsWith('src/tools/personal/launch.ts'))).toBe(true);
    expect(OURS.some((path) => path.endsWith('README.md'))).toBe(true);
    expect(OURS.some((path) => path.endsWith('SECURITY.md'))).toBe(true);
  });
});
