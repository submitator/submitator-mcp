import type * as z from 'zod';
import type { ApiClient } from '../../client.js';
import type { Confirm } from '../consent.js';
import type { ToolHints, ToolResult } from '../types.js';

export interface PersonalContext {
  api: ApiClient;
  // Asks the client's user directly, where the client can (consent.ts).
  confirm: Confirm;
}

// A tool of a personal session. Such a session has one transport and one kind
// of access, so there is less to say than in the agency's ToolSpec.
export interface PersonalToolSpec {
  name: string;
  title: string;
  description: string;
  annotations: ToolHints;
  input: z.ZodObject;
  run(args: Record<string, unknown>, context: PersonalContext): Promise<ToolResult>;
}

export function definePersonalTool<T extends z.ZodObject>(spec: Omit<PersonalToolSpec, 'input' | 'run'> & {
  input: T;
  run(args: z.infer<T>, context: PersonalContext): Promise<ToolResult>;
}): PersonalToolSpec {
  return spec as unknown as PersonalToolSpec;
}
