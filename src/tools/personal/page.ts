import * as z from 'zod';
import { limit } from '../schemas.js';

// The API sends a project's directories and listings whole, so paging happens
// here.
export const pageFields = {
  offset: z.number().int().min(0).optional().describe('Rows to skip: next_offset from the previous page'),
  limit: limit(100, 50).describe('Rows to return, 50 by default, 100 at most, fewer when they are long'),
};

// Rows differ in length (a note, a long link), so a page also ends at a size:
// with it an answer stays under about 8,000 tokens, counting the text and the
// structured copy. Ids and links are dense, down to 2.5 characters a token, and
// the counts and lock sentences around the rows add about 1,000 characters.
const PAGE_CHARACTERS = 9_000;

export function pageOf<T, Row extends object>(
  items: T[],
  args: { offset?: number | undefined; limit?: number | undefined },
  view: (item: T) => Row,
): { rows: Row[]; next_offset: number | undefined } {
  const offset = args.offset ?? 0;
  const rows: Row[] = [];
  let characters = 0;
  for (const item of items.slice(offset, offset + (args.limit ?? 50))) {
    const row = view(item);
    characters += JSON.stringify(row).length;
    if (rows.length > 0 && characters > PAGE_CHARACTERS) break;
    rows.push(row);
  }
  const next = offset + rows.length;
  return { rows, next_offset: next < items.length ? next : undefined };
}
