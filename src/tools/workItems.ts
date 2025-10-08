import { z } from 'zod';
import { UpsertInput, SearchInput, HierarchyInput } from '../schema.js';
import { ensureApis, upsertWorkItem, trigramSim, ensureHierarchy } from '../azure.js';
import { searchByText } from './queries.js';

export function registerWorkItemTools(server: any) {
  // Advanced search with similarity scoring
  server.tool('ado.searchAdvanced', {
    description: 'Advanced search for work items by title text with optional type/area/iteration. Returns scored matches.',
    inputSchema: SearchInput,
    async handler(input: unknown) {
      const parsed = SearchInput.parse(input);
      const project = process.env.ADO_PROJECT!;
      const { wit } = await ensureApis({
        ADO_ORG_URL: process.env.ADO_ORG_URL!,
        ADO_PROJECT: project,
        ADO_PAT: process.env.ADO_PAT
      });
      const items = await searchByText(wit, project, parsed.text, parsed.type, parsed.areaPath, parsed.iterationPath, parsed.top);
      const scored = items.map(i => ({
        id: i.id,
        type: i.fields?.['System.WorkItemType'],
        title: i.fields?.['System.Title'],
        state: i.fields?.['System.State'],
        url: i.url,
        score: trigramSim(String(i.fields?.['System.Title'] ?? ''), parsed.text),
        relations: i.relations?.map(r => ({ rel: r.rel, url: r.url })) ?? []
      })).sort((a,b)=>b.score-a.score);
      return scored;
    }
  });

  // Upsert with duplicate detection & optional linking
  server.tool('ado.upsertWorkItem', {
    description: 'Create or update a Bug/User Story/Feature/Task. Uses trigram similarity + WIQL to avoid duplicates; can link related items.',
    inputSchema: UpsertInput,
    async handler(input: unknown) {
      const parsed = UpsertInput.parse(input);
      const project = process.env.ADO_PROJECT!;
      const { wit } = await ensureApis({
        ADO_ORG_URL: process.env.ADO_ORG_URL!,
        ADO_PROJECT: project,
        ADO_PAT: process.env.ADO_PAT
      });
      const { item, created, duplicateScore } = await upsertWorkItem(wit, { project, ...parsed });
      return {
        id: item.id,
        rev: item.rev,
        created,
        duplicateScore,
        title: item.fields?.['System.Title'],
        type: item.fields?.['System.WorkItemType'],
        state: item.fields?.['System.State'],
        url: item.url
      };
    }
  });

  // Find duplicates only, to let an agent decide
  server.tool('ado.findDuplicates', {
    description: 'Return likely duplicate work items for a proposed title/type with similarity scores.',
    inputSchema: z.object({
      type: z.enum(['Bug','User Story','Feature','Task']).optional(),
      title: z.string().min(3),
      areaPath: z.string().optional(),
      iterationPath: z.string().optional(),
      top: z.number().int().min(1).max(100).default(20)
    }),
    async handler(input: unknown) {
      const parsed = z.object({
        type: z.enum(['Bug','User Story','Feature','Task']).optional(),
        title: z.string().min(3),
        areaPath: z.string().optional(),
        iterationPath: z.string().optional(),
        top: z.number().int().min(1).max(100).default(20)
      }).parse(input);
      const project = process.env.ADO_PROJECT!;
      const { wit } = await ensureApis({
        ADO_ORG_URL: process.env.ADO_ORG_URL!,
        ADO_PROJECT: project,
        ADO_PAT: process.env.ADO_PAT
      });
      const items = await searchByText(wit, project, parsed.title, parsed.type, parsed.areaPath, parsed.iterationPath, parsed.top);
      const scored = items.map(i => ({
        id: i.id,
        type: i.fields?.['System.WorkItemType'],
        title: i.fields?.['System.Title'],
        state: i.fields?.['System.State'],
        url: i.url,
        score: trigramSim(String(i.fields?.['System.Title'] ?? ''), parsed.title)
      })).sort((a,b)=>b.score-a.score);
      return scored;
    }
  });

  // Ensure a hierarchy: Feature -> Stories -> Tasks
  server.tool('ado.ensureHierarchy', {
    description: 'Create/update a Feature and its User Stories (and optional Tasks), linking parent-child appropriately.',
    inputSchema: HierarchyInput,
    async handler(input: unknown) {
      const parsed = HierarchyInput.parse(input);
      const project = process.env.ADO_PROJECT!;
      const { wit } = await ensureApis({
        ADO_ORG_URL: process.env.ADO_ORG_URL!,
        ADO_PROJECT: project,
        ADO_PAT: process.env.ADO_PAT
      });
      const result = await ensureHierarchy(wit, project, { project, ...parsed.feature }, parsed.stories.map(s => ({ project, ...s })), parsed.tasksByStoryTitle);
      return result;
    }
  });

  // Transition work item state
  server.tool('ado.transitionState', {
    description: 'Change the state of a work item by ID, e.g., New -> Active -> Resolved/Closed (board-specific states may vary).',
    inputSchema: z.object({ id: z.number().int(), state: z.string().min(1) }),
    async handler(input: unknown) {
      const parsed = z.object({ id: z.number().int(), state: z.string().min(1) }).parse(input);
      const project = process.env.ADO_PROJECT!;
      const { wit } = await ensureApis({
        ADO_ORG_URL: process.env.ADO_ORG_URL!,
        ADO_PROJECT: project,
        ADO_PAT: process.env.ADO_PAT
      });
      const ops: any[] = [{ op: 'add', path: '/fields/System.State', value: parsed.state }];
      const updated = await wit.updateWorkItem(ops, parsed.id);
      return { id: updated.id, state: updated.fields?.['System.State'] };
    }
  });

  // Add external link (e.g., PR, wiki page) to a work item
  server.tool('ado.addLink', {
    description: 'Attach a hyperlink relation to a work item (e.g., PR URL, design doc).',
    inputSchema: z.object({ id: z.number().int(), url: z.string().url(), comment: z.string().optional() }),
    async handler(input: unknown) {
      const parsed = z.object({ id: z.number().int(), url: z.string().url(), comment: z.string().optional() }).parse(input);
      const project = process.env.ADO_PROJECT!;
      const { wit } = await ensureApis({
        ADO_ORG_URL: process.env.ADO_ORG_URL!,
        ADO_PROJECT: project,
        ADO_PAT: process.env.ADO_PAT
      });
      const ops: any[] = [{
        op: 'add',
        path: '/relations/-',
        value: {
          rel: 'Hyperlink',
          url: parsed.url,
          attributes: parsed.comment ? { comment: parsed.comment } : undefined
        }
      }];
      const updated = await wit.updateWorkItem(ops, parsed.id);
      return { id: updated.id, relations: updated.relations };
    }
  });
}
