import { z } from 'zod';

import {
  type ExecuteProjectTransitionResult,
  type ProjectDetail,
  type WorkflowTransition,
} from '@nodus/contracts';

import { defineTool, type ToolContext } from '../tool-definition.js';
import {
  asArray,
  asRecord,
  asTyped,
  entityLink,
  finalize,
  listBlock,
  str,
} from '../projections.js';
import { field, fieldsOf, projectLabel, shortId } from './write-cards.js';
import { projectsStructureWriteTools } from './projects-structure-write.tools.js';
import { projectsPartsMeta } from './meta/projects-parts.meta.js';

/**
 * Дневные действия проекта (#931, #856): переходы по маршруту, участие,
 * портфель, папки структуры. Без удаления, архивации, переноса проекта,
 * ролей и формул — это решения владельца, а не ассистента. Всё записывается
 * карточкой (ADR-0048).
 */

function projectText(data: unknown, fallback: string): string {
  const root = asRecord(data);
  const project = asRecord(root?.project) ?? root;
  const id = str(project?.id);
  const name = str(project?.name);
  if (!id || !name) return fallback;
  const code = str(project?.code);
  const stage = asRecord(project?.stage);
  const stageName = str(stage?.name);
  return `${fallback}: ${code ? `${code} ` : ''}«${name}»${stageName ? ` → ${stageName}` : ''}`;
}

function projectEntity(data: unknown): { href: string; label: string } | undefined {
  const root = asRecord(data);
  const project = asRecord(root?.project) ?? root;
  const id = str(project?.id);
  if (!id) return undefined;
  return {
    href: `?cards=project:${id}`,
    label: str(project?.name) ?? 'Проект',
  };
}

/** Читает название кнопки и целевой стадии проекта для карточки подтверждения. */
async function transitionLabel(
  ctx: ToolContext,
  projectId: string,
  transitionId: string,
): Promise<{ name: string; toStageName: string | null } | null> {
  const raw = await ctx.read?.(`/projects/${projectId}/transitions`);
  for (const item of asArray(raw)) {
    const tr = asTyped<WorkflowTransition>(item);
    if (tr?.id === transitionId && tr.name) {
      return { name: tr.name, toStageName: tr.toStageName ?? null };
    }
  }
  return null;
}

export const projectsTransitionsTool = defineTool({
  ...projectsPartsMeta['projects.transitions'],
  id: 'projects.transitions',
  title: 'Проекты: доступные переходы',
  description:
    'Доступные переходы маршрута проекта: id перехода, название кнопки, целевой статус и ограничения. Всегда вызывай перед projects.transition: id перехода не угадывается, а берётся отсюда.',
  keywords: [
    'переходы проекта',
    'статус проекта',
    'завершить проект',
    'вернуть проект в работу',
    'project transitions',
  ],
  module: 'projects',
  kind: 'read',
  featureFlag: 'projects',
  hot: false,
  input: z.object({ id: z.uuid() }),
  api: { method: 'GET', path: '/projects/:id/transitions' },
  build: (input) => ({ path: `/projects/${input.id}/transitions` }),
  project: (data: WorkflowTransition[], input) => {
    const rows = asArray(data).map((raw) => {
      const tr = asTyped<WorkflowTransition>(raw);
      if (!tr?.id || !tr.name) return null;
      const blocked =
        tr.blockedBy && tr.blockedBy.length > 0
          ? tr.canOverride
            ? 'заблокирован (можно обойти с причиной)'
            : 'заблокирован'
          : null;
      return [`«${tr.name}» → статус «${tr.toStageName ?? '—'}» (id ${tr.id})`, blocked]
        .filter(Boolean)
        .join(', ');
    });
    const valid = rows.filter((row): row is string => row !== null);
    return {
      text:
        valid.length === 0
          ? 'Доступных переходов нет: проект в архиве или у вас нет прав на кнопки текущего статуса'
          : finalize(listBlock('Доступные переходы проекта', valid, { maxRows: 20 })),
      entity: entityLink('project', input.id, 'Проект'),
    };
  },
});

export const projectsTransitionTool = defineTool({
  ...projectsPartsMeta['projects.transition'],
  id: 'projects.transition',
  title: 'Проекты: выполнить переход',
  description:
    'Сменить статус проекта кнопкой маршрута (из projects.transitions): завершить, перевести в работу, сдать заказчику и т.п. Архивация через ассистента недоступна. Действие появится карточкой подтверждения; права и проверки проверяет API.',
  keywords: [
    'завершить проект',
    'закрыть проект',
    'вернуть проект в работу',
    'сменить статус проекта',
    'перевести проект',
    'project transition',
  ],
  module: 'projects',
  kind: 'write',
  featureFlag: 'projects',
  hot: false,
  input: z.object({
    projectId: z.uuid(),
    transitionId: z.uuid(),
    comment: z.string().trim().min(1).max(2000).optional(),
    override: z.boolean().optional(),
    reason: z.string().trim().min(1).max(500).optional(),
  }),
  api: { method: 'POST', path: '/projects/:id/transitions/:transitionId' },
  build: (input) => ({
    method: 'POST',
    path: `/projects/${input.projectId}/transitions/${input.transitionId}`,
    body: {
      ...(input.comment ? { form: { comment: input.comment } } : {}),
      ...(input.override === true ? { override: true } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    },
  }),
  project: (data: ExecuteProjectTransitionResult) => ({
    text: projectText(data, 'Статус проекта изменён'),
    entity: projectEntity(data),
  }),
  card: {
    title: 'Сменить статус проекта',
    summary: async (input, ctx) => {
      const [label, tr] = await Promise.all([
        projectLabel(ctx, input.projectId),
        transitionLabel(ctx, input.projectId, input.transitionId),
      ]);
      const action = tr
        ? `«${tr.name}»${tr.toStageName ? ` (${tr.toStageName})` : ''}`
        : shortId(input.transitionId);
      return `${label ?? shortId(input.projectId)} → ${action}`;
    },
    fields: async (input, ctx) => {
      const [label, tr] = await Promise.all([
        projectLabel(ctx, input.projectId),
        transitionLabel(ctx, input.projectId, input.transitionId),
      ]);
      return fieldsOf([
        field('Проект', label),
        field('Переход', tr ? tr.name : shortId(input.transitionId)),
        field('Новый статус', tr?.toStageName ?? undefined),
        field('Комментарий', input.comment),
        field('Причина обхода', input.reason),
      ]);
    },
    consequences:
      'Проект перейдёт в выбранный статус маршрута; архивация через ассистента недоступна. Автоматической отмены нет.',
  },
});

export const projectsJoinTool = defineTool({
  ...projectsPartsMeta['projects.join'],
  id: 'projects.join',
  title: 'Проекты: присоединиться',
  description:
    'Присоединиться к открытому проекту наблюдателем. Действие идемпотентно и появится карточкой подтверждения.',
  keywords: ['присоединиться к проекту', 'добавь меня в проект', 'наблюдать за проектом'],
  module: 'projects',
  kind: 'write',
  featureFlag: 'projects',
  hot: false,
  input: z.object({ projectId: z.uuid() }),
  api: { method: 'POST', path: '/projects/:id/join' },
  build: (input) => ({ method: 'POST', path: `/projects/${input.projectId}/join` }),
  project: (data: ProjectDetail) => ({
    text: projectText(data, 'Вы присоединились к проекту'),
    entity: projectEntity(data),
  }),
  card: {
    title: 'Присоединиться к проекту',
    summary: async (input, ctx) =>
      `Вы → ${(await projectLabel(ctx, input.projectId)) ?? shortId(input.projectId)}`,
    fields: async (input, ctx) =>
      fieldsOf([field('Проект', await projectLabel(ctx, input.projectId))]),
    consequences:
      'Вы станете наблюдателем проекта. Автоматической отмены нет — выйти можно действием «Покинуть проект».',
  },
});

export const projectsLeaveTool = defineTool({
  ...projectsPartsMeta['projects.leave'],
  id: 'projects.leave',
  title: 'Проекты: покинуть',
  description:
    'Покинуть проект, в который сотрудник вступил наблюдателем. Действие идемпотентно и появится карточкой подтверждения.',
  keywords: ['покинуть проект', 'выйти из проекта', 'убери меня из наблюдателей'],
  module: 'projects',
  kind: 'write',
  featureFlag: 'projects',
  hot: false,
  input: z.object({ projectId: z.uuid() }),
  api: { method: 'POST', path: '/projects/:id/leave' },
  build: (input) => ({ method: 'POST', path: `/projects/${input.projectId}/leave` }),
  project: (data: ProjectDetail) => ({
    text: projectText(data, 'Вы покинули проект'),
    entity: projectEntity(data),
  }),
  card: {
    title: 'Покинуть проект',
    summary: async (input, ctx) =>
      `Вы выходите из ${(await projectLabel(ctx, input.projectId)) ?? shortId(input.projectId)}`,
    fields: async (input, ctx) =>
      fieldsOf([field('Проект', await projectLabel(ctx, input.projectId))]),
    consequences:
      'Вы перестанете видеть проект как участник. Вступить снова можно действием «Присоединиться»; автоматической отмены нет.',
  },
});

export const projectsPartsTools = [
  projectsTransitionsTool,
  projectsTransitionTool,
  projectsJoinTool,
  projectsLeaveTool,
  ...projectsStructureWriteTools,
];
