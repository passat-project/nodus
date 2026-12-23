import type {
  ProjectArchivedFilter,
  ProjectRef,
  ProjectSortDir,
  ProjectSortField,
} from '@nodus/contracts';
import type { Prisma } from '../../generated/prisma/client.js';

/** Облегчённая проекция строки проекта для журнала (#1431): без тяжёлых JSON-деревьев и описания. */
export const projectListSelect = {
  id: true,
  name: true,
  color: true,
  typeId: true,
  workflowId: true,
  stageId: true,
  systemState: true,
  stateChangedAt: true,
  portfolioId: true,
  managerId: true,
  assistantIds: true,
  visibility: true,
  status: true,
  completedAt: true,
  archivedAt: true,
  startedAt: true,
  endsAt: true,
  customFields: true,
  creatorId: true,
  createdAt: true,
  updatedAt: true,
  type: { select: { id: true, name: true } },
  portfolio: { select: { id: true, name: true } },
} as const;

export type ProjectListRow = Prisma.ProjectGetPayload<{ select: typeof projectListSelect }>;

/** Строка проекта для карточки и мутаций; участники — отдельно (mapper). */
export const projectSelect = {
  id: true,
  name: true,
  description: true,
  color: true,
  typeId: true,
  workflowId: true,
  stageId: true,
  systemState: true,
  stateChangedAt: true,
  portfolioId: true,
  managerId: true,
  assistantIds: true,
  visibility: true,
  status: true,
  completedAt: true,
  archivedAt: true,
  startedAt: true,
  endsAt: true,
  customFields: true,
  folderTreeJson: true,
  schemeJson: true,
  creatorId: true,
  createdAt: true,
  updatedAt: true,
  type: { select: { id: true, name: true, form: true, defaultTabsJson: true } },
  portfolio: { select: { id: true, name: true } },
} as const;

export type ProjectRow = Prisma.ProjectGetPayload<{ select: typeof projectSelect }>;

/** Строка ссылки проекта: имя/цвет/видимость + СЫРЫЕ значения атрибутов (эффективный
 *  шифр, включая формулу типа, выводит порт ссылок — #657, #1794). */
export interface ProjectRefRow {
  id: string;
  typeId: string;
  values: Prisma.JsonValue;
  name: string;
  color: ProjectRef['color'];
  visibility: 'open' | 'secret';
}

/** Позиция курсора журнала: keyset для дефолтной оси (pin DESC, updated_at DESC, id DESC)
 *  или числовое смещение для остальных осей серверной сортировки (#856). */
export type ProjectListCursor =
  | { kind: 'activity'; at: string; id: string; pinnedAt?: string | null }
  | { kind: 'offset'; offset: number };

export interface ProjectListFilter {
  /** Проекты, где актёр участвует (любой источник); null — весь видимый срез. */
  participantOf: string | null;
  /** Роль для scope mine/role: источник участия (participant = task|member). */
  roleSource: string[] | null;
  myProjectIds: string[];
  seeAll: boolean;
  search?: string;
  visibility?: 'open' | 'secret';
  status?: 'active' | 'completed' | 'archived';
  /** Фильтр по типу проекта (#856). */
  typeId?: string;
  /** Фильтр по одному статусу маршрута (#856). */
  stageId?: string;
  /** Фильтр по набору статусов маршрута (#856). */
  stageIds?: string[];
  /** Фильтр системного архива (#856): exclude / only / all. */
  archived?: ProjectArchivedFilter;
  /** Серверная ось и направление сортировки (#856). */
  sortBy?: ProjectSortField;
  sortDir?: ProjectSortDir;
  /** Упорядоченный каталог стадий для `sortBy = 'stage'` через `array_position` (I3). */
  orderedStageIds?: readonly string[];
  portfolioId?: string;
  clientId?: string;
  memberId?: string;
  /** Только проекты, где указанный сотрудник ждёт ручной кнопки (`project_action_holders`, #1416). */
  actionRequiredForUserId?: string;
  /** Пользователь, чьи личные закрепления (`project_pins`) поднимают строки вверх журнала. */
  pinUserId?: string;
  /** Предсобранное SQL-условие универсального фильтра `FilterGroup` (#1319). */
  treeWhereSql?: Prisma.Sql;
}

export interface ProjectWriteData {
  id?: string;
  name: string;
  description: string;
  color: string;
  typeId: string;
  workflowId: string;
  stageId: string;
  systemState: string;
  stateChangedAt?: Date;
  status?: string;
  completedAt?: Date | null;
  portfolioId: string | null;
  managerId: string;
  assistantIds: Prisma.InputJsonValue;
  visibility: string;
  creatorId: string;
  startedAt: Date | null;
  endsAt: Date | null;
  customFields: Prisma.InputJsonValue;
  folderTreeJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
  schemeJson?: Prisma.InputJsonValue;
}

export type ProjectFieldsPatch = Partial<Omit<ProjectWriteData, 'creatorId'>> & {
  status?: string;
  completedAt?: Date | null;
  archivedAt?: Date | null;
  lastStageChangeVia?: string | null;
};

/** Данные управления (руководитель + помощники) для синка участников. */
export interface ProjectManagement {
  managerId: string;
  assistantIds: string[];
}
