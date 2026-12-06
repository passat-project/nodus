import type { ProjectRef } from '@nodus/contracts';
import type { Prisma } from '../../generated/prisma/client.js';

/** Строка проекта для DTO и прав; участники — отдельно (mapper). */
export const projectSelect = {
  id: true,
  name: true,
  description: true,
  color: true,
  typeId: true,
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
  type: { select: { id: true, name: true, form: true, defaultTabsJson: true } },
  portfolio: { select: { id: true, name: true } },
} as const;

export type ProjectRow = Prisma.ProjectGetPayload<{ select: typeof projectSelect }>;

/** Строка ссылки проекта: имя/цвет + СЫРЫЕ значения атрибутов (эффективный
 *  шифр, включая формулу типа, выводит порт ссылок — #657). */
export interface ProjectRefRow {
  id: string;
  typeId: string;
  values: Prisma.JsonValue;
  name: string;
  color: ProjectRef['color'];
}

/** Позиция keyset-курсора журнала: порядок (updated_at DESC, id DESC). */
export interface ProjectListCursor {
  at: string;
  id: string;
}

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
  portfolioId?: string;
  clientId?: string;
  memberId?: string;
}

export interface ProjectWriteData {
  name: string;
  description: string;
  color: string;
  typeId: string;
  portfolioId: string | null;
  managerId: string;
  assistantIds: Prisma.InputJsonValue;
  visibility: string;
  creatorId: string;
  startedAt: Date | null;
  endsAt: Date | null;
  customFields: Prisma.InputJsonValue;
}

export type ProjectFieldsPatch = Partial<Omit<ProjectWriteData, 'creatorId'>> & {
  status?: string;
  completedAt?: Date | null;
  archivedAt?: Date | null;
};

/** Данные управления (руководитель + помощники) для синка участников. */
export interface ProjectManagement {
  managerId: string;
  assistantIds: string[];
}
