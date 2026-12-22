import {
  customFieldIdOfKey,
  extractActorTokens,
  type FilterableRefFieldType,
  type FilterGroup,
} from '@nodus/contracts';

import { getMockActor } from '../mock-actor.js';
import { demoCounterparties } from './counterparties.js';
import { demoLetters } from './letters.js';
import {
  collectFilterTreeWarnings,
  evalMockFilterTree,
  mockTreeHasField,
  projectFieldGetter,
} from './mock-filter-tree-eval.js';
import { demoNodeRows } from './project-nodes.js';
import { visibleProjectRows } from './project-views.js';
import { demoTasks } from './task-items.js';
import { demoUserCards, demoUserListItems } from './users.js';

/**
 * Предпросмотр количества подходящих сущностей под `filterTree` в MSW-моках (#1749).
 */
export function previewMockFilterCount(
  type: FilterableRefFieldType,
  filterTree: FilterGroup | null | undefined,
): { count: number; hasDynamicActor: boolean; warnings: string[] } {
  const actor = getMockActor();
  const hasDynamicActor = extractActorTokens(filterTree).some(
    (token) => token.kind === 'me' || token.kind === 'department' || token.kind === 'role',
  );
  const warnings = collectFilterTreeWarnings(filterTree);

  switch (type) {
    case 'project': {
      const hasArchived = mockTreeHasField(filterTree, 'archived');
      const visible = visibleProjectRows(actor).filter((r) => hasArchived || r.archivedAt === null);
      const count = visible.filter((row) =>
        evalMockFilterTree(filterTree, projectFieldGetter(row.id, row, actor), actor.id),
      ).length;
      return { count, hasDynamicActor, warnings };
    }
    case 'task': {
      const count = demoTasks.filter((task) =>
        evalMockFilterTree(
          filterTree,
          (field) => {
            const cfId = customFieldIdOfKey(field);
            if (cfId !== null) return task.customFields[cfId];
            switch (field) {
              case 'title':
                return task.title;
              case 'number':
                return task.number;
              case 'type':
                return task.type?.id;
              case 'stage':
                return task.stage.id;
              case 'project':
                return task.project?.id;
              case 'assignee':
                return task.assignee?.id;
              case 'creator':
                return task.creator.id;
              case 'deadline':
                return task.deadline;
              case 'createdAt':
                return task.updatedAt;
              default:
                return undefined;
            }
          },
          actor.id,
        ),
      ).length;
      return { count, hasDynamicActor, warnings };
    }
    case 'letter': {
      const count = demoLetters.filter((letter) =>
        evalMockFilterTree(
          filterTree,
          (field) => {
            const cfId = customFieldIdOfKey(field);
            if (cfId !== null) return letter.customFields?.[cfId];
            switch (field) {
              case 'subject':
                return letter.subject;
              case 'regNumber':
                return letter.regNumber;
              case 'direction':
                return letter.direction;
              case 'stage':
                return letter.stage.id;
              case 'project':
                return letter.project?.id;
              case 'correspondent':
                return letter.counterparty?.id;
              case 'createdAt':
                return letter.registeredAt ?? letter.receivedAt;
              default:
                return undefined;
            }
          },
          actor.id,
        ),
      ).length;
      return { count, hasDynamicActor, warnings };
    }
    case 'counterparty': {
      const hasArchived = mockTreeHasField(filterTree, 'archived');
      const count = demoCounterparties
        .filter((c) => hasArchived || c.archivedAt === null)
        .filter((c) =>
          evalMockFilterTree(
            filterTree,
            (field) => {
              switch (field) {
                case 'shortName':
                  return c.shortName;
                case 'fullName':
                  return c.fullName;
                case 'unp':
                  return c.unp;
                case 'address':
                  return c.address;
                case 'archived':
                  return c.archivedAt !== null;
                case 'createdAt':
                  return c.createdAt;
                default:
                  return undefined;
              }
            },
            actor.id,
          ),
        ).length;
      return { count, hasDynamicActor, warnings };
    }
    case 'user': {
      const cardsById = new Map(demoUserCards.map((c) => [c.id, c]));
      const count = demoUserListItems.filter((u) =>
        evalMockFilterTree(
          filterTree,
          (field) => {
            const cfId = customFieldIdOfKey(field);
            if (cfId !== null) return cardsById.get(u.id)?.customFields?.[cfId];
            switch (field) {
              case 'fullName':
                return u.displayName;
              case 'email':
                return u.email;
              case 'department':
                return u.departmentId;
              case 'position':
                return u.positionId;
              case 'status':
                return u.status;
              default:
                return undefined;
            }
          },
          actor.id,
        ),
      ).length;
      return { count, hasDynamicActor, warnings };
    }
    case 'node': {
      const visibleProjIds = new Set(visibleProjectRows(actor).map((p) => p.id));
      const count = demoNodeRows
        .filter((n) => visibleProjIds.has(n.projectId))
        .filter((n) =>
          evalMockFilterTree(
            filterTree,
            (field) => {
              const cfId = customFieldIdOfKey(field);
              if (cfId !== null) return n.customFields[cfId];
              if (field === 'name') return n.name;
              if (field === 'kind') return n.kindId;
              return undefined;
            },
            actor.id,
          ),
        ).length;
      return { count, hasDynamicActor, warnings };
    }
    case 'registry_row':
      return { count: 0, hasDynamicActor, warnings };
  }
}
