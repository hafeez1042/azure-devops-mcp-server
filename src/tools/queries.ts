import type * as azdev from 'azure-devops-node-api';
import { WorkItemExpand } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces';

export async function searchByText(
  wit: azdev.WorkItemTrackingApi,
  project: string,
  text: string,
  type?: string,
  areaPath?: string,
  iterationPath?: string,
  top = 20
) {
  const escaped = text.replace(/\"/g, '\\\"').replace(/"/g, '\"');
  const where: string[] = [
    '[System.TeamProject] = @project',
    `CONTAINS([System.Title], "\"${escaped}\"")`
  ];
  if (type) where.push(`[System.WorkItemType] = '${type}'`);
  if (areaPath) where.push(`[System.AreaPath] = "${areaPath}"`);
  if (iterationPath) where.push(`[System.IterationPath] = "${iterationPath}"`);
  const wiql = `SELECT [System.Id], [System.Title], [System.State], [System.WorkItemType]
                FROM WorkItems WHERE ${where.join(' AND ')}
                ORDER BY [System.ChangedDate] DESC`;
  const result = await wit.queryByWiql({ query: wiql }, { project });
  const ids = (result.workItems ?? []).slice(0, top).map(w => w.id!).filter(Boolean);
  if (!ids.length) return [];
  const items = await wit.getWorkItems(ids, undefined, undefined, WorkItemExpand.Relations);
  return items;
}
