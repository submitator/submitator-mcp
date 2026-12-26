import type { CallToolResult } from '@modelcontextprotocol/server';
import type { ApiFailure } from '../../client.js';
import { refusal } from '../../result.js';

// The API words its refusals for the person who reads them, links included, so
// they go out as they are: the hints of ../../result.ts are the agency's.
// `note` is one more line from the tool itself.
export function failure(error: ApiFailure, note?: string): CallToolResult {
  const lines = [`${error.code}${error.status ? ` (HTTP ${error.status})` : ''}: ${error.message}`];
  if (error.retry_after !== undefined) lines.push(`Retry after ${error.retry_after} seconds.`);
  if (note) lines.push(note);
  if (error.request_id) lines.push(`Request id: ${error.request_id}`);
  return refusal(lines.join('\n'));
}
