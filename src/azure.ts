import * as azdev from 'azure-devops-node-api';
import { WorkItem, WorkItemExpand, Wiql } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces';

export interface AdoEnv {
  ADO_ORG_URL: string;          // e.g. https://dev.azure.com/contoso
  ADO_PROJECT: string;          // e.g. MyProject
  ADO_PAT?: string;             // Personal Access Token (recommended)
}

export type WorkItemType = 'Bug' | 'User Story' | 'Feature' | 'Task';

export interface UpsertOptions {
  project: string;
  type: WorkItemType;
  title: string;
  description?: string;
  areaPath?: string;
  iterationPath?: string;
  tags?: string[];
  detectDuplicatesBy?: 'title' | 'title+area' | 'title+iteration';
  linkToIds?: number[]; // IDs to relate to
  state?: string;
  priority?: number;
}

export async function getAdoConnection(env: AdoEnv) {
  const { ADO_ORG_URL, ADO_PAT } = env;
  if (!ADO_ORG_URL) throw new Error('ADO_ORG_URL is required');
  const authHandler = ADO_PAT
    ? azdev.getPersonalAccessTokenHandler(ADO_PAT)
    : undefined;
  const connection = new azdev.WebApi(ADO_ORG_URL, authHandler);
  return connection;
}

function normText(t: string) {
  return t.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function trigrams(t: string): Set<string> {
  const n = 3;
  const s = `  ${normText(t)}  `;
  const g = new Set<string>();
  for (let i = 0; i <= s.length - n; i++) g.add(s.slice(i, i+n));
  return g;
}

export function trigramSim(a: string, b: string) {
  const A = trigrams(a);
  const B = trigrams(b);
  const inter = new Set([...A].filter(x => B.has(x)));
  const union = new Set([...A, ...B]);
  return union.size === 0 ? 0 : inter.size / union.size;
}

export async function wiqlQueryByTitle(
  witApi: azdev.WorkItemTrackingApi,
  project: string,
  text: string,
  type?: string,
  areaPath?: string,
  iterationPath?: string,
  top: number = 50
) {
  const escaped = text.replace(/"/g, '\"');
  const filters: string[] = [
    "[System.TeamProject] = @project",
    `CONTAINS([System.Title], "\"${escaped}\")`
  ];
  if (type) filters.push(`[System.WorkItemType] = '${type}'`);
  if (areaPath) filters.push(`[System.AreaPath] = "${areaPath}"`);
  if (iterationPath) filters.push(`[System.IterationPath] = "${iterationPath}"`);
  const wiql: Wiql = {
    query: `SELECT [System.Id], [System.Title], [System.State], [System.WorkItemType]
            FROM WorkItems
            WHERE ${filters.join(' AND ')}
            ORDER BY [System.ChangedDate] DESC`
  };
  const res = await witApi.queryByWiql(wiql, { project });
  const ids = (res.workItems ?? []).slice(0, top).map(w => w.id!).filter(Boolean);
  if (!ids.length) return [];
  const items = await witApi.getWorkItems(ids, undefined, undefined, WorkItemExpand.Relations);
  return items;
}

export async function findBestDuplicate(
  witApi: azdev.WorkItemTrackingApi,
  project: string,
  opts: UpsertOptions
) {
  const candidates = await wiqlQueryByTitle(
    witApi, project, opts.title, opts.type,
    opts.detectDuplicatesBy === 'title+area' ? opts.areaPath : undefined,
    opts.detectDuplicatesBy === 'title+iteration' ? opts.iterationPath : undefined,
    50
  );
  if (!candidates.length) return undefined;
  const scored = candidates.map(wi => ({
    wi,
    score: trigramSim(String(wi.fields?['System.Title'] ?? ''), opts.title)
  })).sort((a,b)=>b.score-a.score);
  return scored[0];
}

export async function linkMany(
  witApi: azdev.WorkItemTrackingApi, sourceId: number, targets: number[], relationType = 'System.LinkTypes.Related'
) {
  if (!targets?.length) return;
  const existing = await witApi.getWorkItem(sourceId, undefined, undefined, WorkItemExpand.Relations);
  const existingRels = existing.relations ?? [];
  const need = targets.filter(t => !existingRels.some(r => r.url?.endsWith(`/${t}`)));
  if (!need.length) return;
  const relOps = need.map(t => ({
    op: 'add',
    path: '/relations/-',
    value: { rel: relationType, url: `${existing.url?.replace(/\/(\d+)$/.source, '')}/${t}` }
  }));
  await witApi.updateWorkItem(relOps as any, sourceId);
}

export async function linkParent(
  witApi: azdev.WorkItemTrackingApi, childId: number, parentId: number
) {
  // On the child, add a Parent relation to the parent
  const op = [{
    op: 'add',
    path: '/relations/-',
    value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `vstfs:///WorkItemTracking/WorkItem/${parentId}` }
  }];
  await witApi.updateWorkItem(op as any, childId);
}

export async function upsertWorkItem(
  witApi: azdev.WorkItemTrackingApi,
  opts: UpsertOptions,
  duplicateThreshold: number = 0.62 // tweakable
): Promise<{item: WorkItem, created: boolean, duplicateScore?: number}> {
  const { project, type, title, description, areaPath, iterationPath, tags, linkToIds, state, priority } = opts;
  const best = await findBestDuplicate(witApi, project, opts);
  const toTags = (tags?.length ? tags.join('; ') : undefined);

  const patchOps: any[] = [];
  patchOps.push({ op: 'add', path: '/fields/System.Title', value: title });
  if (description) patchOps.push({ op: 'add', path: '/fields/System.Description', value: description });
  if (areaPath) patchOps.push({ op: 'add', path: '/fields/System.AreaPath', value: areaPath });
  if (iterationPath) patchOps.push({ op: 'add', path: '/fields/System.IterationPath', value: iterationPath });
  if (toTags) patchOps.push({ op: 'add', path: '/fields/System.Tags', value: toTags });
  if (priority !== undefined) patchOps.push({ op: 'add', path: '/fields/Microsoft.VSTS.Common.Priority', value: priority });
  if (state) patchOps.push({ op: 'add', path: '/fields/System.State', value: state });

  if (best && best.score >= duplicateThreshold) {
    const id = best.wi.id!;
    // Only update changed fields
    const existing = best.wi;
    const updateOps = patchOps.filter(op => {
      const current = existing.fields?.[op.path.replace('/fields/', '')];
      return op.value && op.value !== current;
    });
    const updated = updateOps.length ? await witApi.updateWorkItem(updateOps as any, id) : existing;
    if (linkToIds?.length) await linkMany(witApi, updated.id!, linkToIds);
    return { item: updated, created: false, duplicateScore: best.score };
  } else {
    const created = await witApi.createWorkItem(patchOps as any, project, type);
    if (linkToIds?.length) await linkMany(witApi, created.id!, linkToIds);
    return { item: created, created: true, duplicateScore: best?.score };
  }
}

export async function ensureHierarchy(
  witApi: azdev.WorkItemTrackingApi,
  project: string,
  feature: UpsertOptions,
  stories: UpsertOptions[],
  storyTasks: Record<string, UpsertOptions[]> = {}
) {
  const featureRes = await upsertWorkItem(witApi, feature);
  const featureId = featureRes.item.id!;
  const storyResults: {id: number, created: boolean}[] = [];

  for (const s of stories) {
    const res = await upsertWorkItem(witApi, { ...s, linkToIds: [...(s.linkToIds ?? [])] });
    const sid = res.item.id!;
    // Link story -> parent feature
    await linkParent(witApi, sid, featureId);
    storyResults.push({ id: sid, created: res.created });

    const tasks = storyTasks[s.title] ?? [];
    for (const t of tasks) {
      const tres = await upsertWorkItem(witApi, { ...t });
      await linkParent(witApi, tres.item.id!, sid);
    }
  }
  return { featureId, stories: storyResults };
}

export async function ensureApis(env: AdoEnv) {
  const conn = await getAdoConnection(env);
  const wit = await conn.getWorkItemTrackingApi();
  return { wit };
}
