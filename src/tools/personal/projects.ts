import * as z from 'zod';
import { success } from '../../result.js';
import { projectId } from '../schemas.js';
import { failure } from './result.js';
import type { Project, ProjectDetails } from './shapes.js';
import { definePersonalTool } from './types.js';
import { projectRow, projectView } from './views.js';

export const listProjects = definePersonalTool({
  name: 'list_projects',
  title: 'List projects',
  description:
    "The person's projects, newest first, each with its status, Domain Rating, credits (held ones belong to directories already picked) and how many listings are in each status. A project without credits has no active plan.",
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  input: z.object({}),
  async run(_args, { api }) {
    const result = await api.request<{ projects: Project[] }>({ method: 'GET', path: '/projects' });
    if (!result.ok) return failure(result.error);
    return success({ projects: result.data.projects.map(projectRow) });
  },
});

export const getProject = definePersonalTool({
  name: 'get_project',
  title: 'Read a project',
  description:
    'One project: status, credits, how many listings are in each status, what waits for the person (needs_from_you, with a link for each step), how many directories start a day (pace, absent when they all start at once), whether Submitator also adds directories on its own (auto_assign), the badge, and the link to its results page.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  input: z.object({ project_id: projectId }),
  async run(args, { api }) {
    const result = await api.request<{ project: ProjectDetails }>({ method: 'GET', path: `/projects/${args.project_id}` });
    if (!result.ok) return failure(result.error);
    return success({ project: projectView(result.data.project) });
  },
});
