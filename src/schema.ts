import { z } from 'zod';

export const UpsertInput = z.object({
  type: z.enum(['Bug', 'User Story', 'Feature', 'Task']),
  title: z.string().min(3),
  description: z.string().optional(),
  areaPath: z.string().optional(),
  iterationPath: z.string().optional(),
  tags: z.array(z.string()).optional(),
  detectDuplicatesBy: z.enum(['title', 'title+area', 'title+iteration']).default('title'),
  linkToIds: z.array(z.number().int()).optional(),
  state: z.string().optional(),
  priority: z.number().int().min(1).max(4).optional()
});

export const SearchInput = z.object({
  text: z.string().min(1),
  type: z.enum(['Bug', 'User Story', 'Feature', 'Task']).optional(),
  areaPath: z.string().optional(),
  iterationPath: z.string().optional(),
  top: z.number().int().min(1).max(100).default(20)
});

export const HierarchyInput = z.object({
  feature: UpsertInput.extend({ type: z.literal('Feature') }),
  stories: z.array(UpsertInput.extend({ type: z.literal('User Story') })),
  tasksByStoryTitle: z.record(z.string(), z.array(UpsertInput.extend({ type: z.literal('Task') }))).default({})
});

export type UpsertInput = z.infer<typeof UpsertInput>;
export type SearchInput = z.infer<typeof SearchInput>;
export type HierarchyInput = z.infer<typeof HierarchyInput>;
