import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ProjectRef } from '@nodus/contracts';
import { NO_PORTFOLIO_FILTER, SYSTEM_FIELD_IDS } from '@nodus/contracts';
import { Prisma } from '../../generated/prisma/client.js';

import { PrismaService } from '../../core/database/prisma.service.js';
import { escapeLikePattern as escapeLike } from '../../core/database/like-pattern.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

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
  type: { select: { id: true, name: true, form: true } },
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

/**
 * Единственная точка доступа модуля к таблице `projects` (patterns.md);
 * участники — participants.repository, типы/портфели — своими репозиториями.
 * `portal_settings` модулю проектов больше не принадлежит (#738); таблица
 * живёт в модуле «Настройки портала» (#558).
 */
@Injectable()
export class ProjectsRepository {
  constructor(private readonly prisma: PrismaService) {}

  visibleWhere(filter: ProjectListFilter): Prisma.ProjectWhereInput {
    const and: Prisma.ProjectWhereInput[] = [];
    if (!filter.seeAll) {
      const openOrMine: Prisma.ProjectWhereInput[] = [{ visibility: 'open' }];
      if (filter.myProjectIds.length > 0) openOrMine.push({ id: { in: filter.myProjectIds } });
      and.push({ OR: openOrMine });
    }
    const mine = filter.participantOf;
    if (mine) and.push({ id: { in: filter.myProjectIds } });
    if (mine && filter.roleSource) {
      and.push({
        participants: { some: { userId: mine, source: { in: filter.roleSource } } },
      });
    }
    if (filter.memberId) and.push({ participants: { some: { userId: filter.memberId } } });
    if (filter.visibility) and.push({ visibility: filter.visibility });
    if (filter.status) and.push({ status: filter.status });
    if (filter.portfolioId) {
      // Сентинел `none` — папка «Без портфеля» журнала (#559): группа ещё
      // не назначена ни одному портфелю.
      and.push({
        portfolioId: filter.portfolioId === NO_PORTFOLIO_FILTER ? null : filter.portfolioId,
      });
    }
    // Заказчик — атрибут (Р9 #631): вкладка «Проекты» карточки контрагента.
    if (filter.clientId) {
      and.push({
        customFields: { path: [SYSTEM_FIELD_IDS.projectClient], equals: filter.clientId },
      });
    }
    if (filter.search) {
      // contains маппится в LIKE: спецсимволы ввода экранированы (security
      // #460). Шифр — атрибут (Р9 #631): поиск по нему — по JSONB-ключу
      // системного поля, колонка code заморожена.
      const needle = escapeLike(filter.search);
      and.push({
        OR: [
          { name: { contains: needle, mode: 'insensitive' } },
          {
            customFields: {
              path: [SYSTEM_FIELD_IDS.projectCode],
              string_contains: needle,
            },
          },
        ],
      });
    }
    return and.length > 0 ? { AND: and } : {};
  }

  /** Страница журнала (updated_at DESC, id DESC) + 1 строка — признак следующей. */
  async findPage(
    filter: ProjectListFilter,
    cursor: ProjectListCursor | null,
    limit: number,
  ): Promise<ProjectRow[]> {
    const base = this.visibleWhere(filter);
    const baseAnd = Array.isArray(base.AND) ? base.AND : base.AND ? [base.AND] : [];
    const where: Prisma.ProjectWhereInput = { ...base };
    if (cursor) {
      const at = new Date(cursor.at);
      const keyset: Prisma.ProjectWhereInput = {
        OR: [{ updatedAt: { lt: at } }, { updatedAt: at, id: { lt: cursor.id } }],
      };
      where.AND = [...baseAnd, keyset];
    }
    return this.prisma.project.findMany({
      select: projectSelect,
      where,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
  }

  /**
   * Счётчики журнала по папкам-портфелям (#559): видимый срез, разложенный по
   * статусам. `portfolioId: null` — проекты без портфеля. Один `groupBy` без
   * выгрузки строк: счётчик журнала полный, даже когда страница не долистана.
   */
  async portfolioCounts(
    filter: ProjectListFilter,
  ): Promise<{ portfolioId: string | null; status: string; count: number }[]> {
    const rows = await this.prisma.project.groupBy({
      by: ['portfolioId', 'status'],
      where: this.visibleWhere(filter),
      _count: { _all: true },
    });
    return rows.map((row) => ({
      portfolioId: row.portfolioId,
      status: row.status,
      count: row._count._all,
    }));
  }

  findById(id: string, tx?: TransactionClient): Promise<ProjectRow | null> {
    const client = tx ?? this.prisma;
    return client.project.findUnique({ select: projectSelect, where: { id } });
  }
  findByIdForUpdate(tx: TransactionClient, id: string): Promise<ProjectRow | null> {
    return tx.project.findUnique({ select: projectSelect, where: { id } });
  }

  /** Id проектов типа (смена формы типа меняет привязки атрибутов — формулы
   *  ячеек проектов этого типа пересчитываются, #632). Порядок стабильный:
   *  партии пересчёта берут строки в одном порядке (профилактика 40P01). */
  async idsByType(typeId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).project.findMany({
      select: { id: true },
      where: { typeId },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  /** Блокировка строки проекта в транзакции писателя состава
   *  (`SELECT … FOR UPDATE`): писатель ждёт коммита смены видимости и видит
   *  актуальное значение — гонка join/recompute/addManual с `open→secret`
   *  закрывается (иначе ряд `joined`/`task` успевает лечь после очистки). */
  async lockForUpdate(
    tx: TransactionClient,
    id: string,
  ): Promise<{ id: string; visibility: string; status: string } | null> {
    const rows = await tx.$queryRaw<{ id: string; visibility: string; status: string }[]>(
      Prisma.sql`SELECT id, visibility, status FROM projects WHERE id = ${id}::uuid FOR UPDATE`,
    );
    return rows[0] ?? null;
  }

  async create(data: ProjectWriteData, tx: TransactionClient): Promise<ProjectRow> {
    return tx.project.create({ select: projectSelect, data: { ...data, id: randomUUID() } });
  }

  async update(tx: TransactionClient, id: string, patch: ProjectFieldsPatch): Promise<ProjectRow> {
    return tx.project.update({ select: projectSelect, where: { id }, data: patch });
  }

  /** Активность журнала: смена состава/статуса поднимает проект вручную
   *  (осорт-ось updated_at без правки полей). */
  async touch(tx: TransactionClient, id: string): Promise<void> {
    await tx.project.updateMany({ where: { id }, data: { updatedAt: new Date() } });
  }

  /** Уборка значений удалённого атрибута области `project` (#556, F1, Р11):
   *  идемпотентна, журнал не поднимает (администраторская гигиена данных). */
  async removeCustomFieldValues(tx: TransactionClient, fieldId: string): Promise<number> {
    return tx.$executeRaw(Prisma.sql`
      UPDATE projects
      SET custom_fields = custom_fields - ${fieldId}::text
      WHERE custom_fields ? ${fieldId}::text
    `);
  }

  /** Id проектов, где актёр участвует (любой источник). */
  async participantProjectIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.projectParticipant.findMany({
      select: { projectId: true },
      where: { userId },
      distinct: ['projectId'],
    });
    return rows.map((row) => row.projectId);
  }

  /** Все id открытых проектов (ветка видимости задач Р3). */
  async openProjectIds(): Promise<string[]> {
    const rows = await this.prisma.project.findMany({
      select: { id: true },
      where: { visibility: 'open' },
    });
    return rows.map((row) => row.id);
  }

  /** Все id секретных проектов (ветка hidden Р3). */
  async secretProjectIds(): Promise<string[]> {
    const rows = await this.prisma.project.findMany({
      select: { id: true },
      where: { visibility: 'secret' },
    });
    return rows.map((row) => row.id);
  }

  /** Сырые строки ссылок проектов по id (read-порт): без фильтра видимости —
   *  его решает потребитель (refsFor актёру / список бесед по членству).
   *  Шифр здесь НЕ выводится: он атрибут (Р9 #631), а эффективное значение
   *  может считать формула типа — порт ссылок берёт его тем же путём, что
   *  журнал (`FORMULA_CELLS.stateFor`, #657). Тип проекта отдаётся подсказкой
   *  места: без неё батч-расчёт формул читал бы каждый проект отдельно. */
  async refsByIds(ids: readonly string[]): Promise<ProjectRefRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.project.findMany({
      // Колонка code заморожена: шифр — значение атрибута (Р9 #631).
      select: { id: true, typeId: true, customFields: true, name: true, color: true },
      where: { id: { in: [...new Set(ids)] } },
    });
    return rows.map((row) => ({
      id: row.id,
      typeId: row.typeId,
      values: row.customFields,
      name: row.name,
      color: row.color as ProjectRef['color'],
    }));
  }

  /** Место счёта (#630): проекты пачкой со значениями, типом и портфелем. */
  async numberContext(
    ids: readonly string[],
    tx?: TransactionClient,
  ): Promise<
    {
      id: string;
      name: string;
      typeId: string;
      portfolioId: string | null;
      customFields: unknown;
      createdAt: Date;
    }[]
  > {
    if (ids.length === 0) return [];
    return (tx ?? this.prisma).project.findMany({
      select: {
        id: true,
        name: true,
        typeId: true,
        portfolioId: true,
        customFields: true,
        createdAt: true,
      },
      where: { id: { in: [...new Set(ids)] } },
    });
  }

  /** Записи-носители номера (#630): проекты отмеченных типов. */
  async listByTypes(
    typeIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<
    {
      id: string;
      name: string;
      typeId: string;
      portfolioId: string | null;
      customFields: unknown;
      visibility: string;
      createdAt: Date;
    }[]
  > {
    if (typeIds.length === 0) return [];
    return (tx ?? this.prisma).project.findMany({
      select: {
        id: true,
        name: true,
        typeId: true,
        portfolioId: true,
        customFields: true,
        visibility: true,
        createdAt: true,
      },
      where: { typeId: { in: [...new Set(typeIds)] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * Краткое состояние проектов для модуля «База знаний» без блокировки строк (#1208):
   * возвращает видимость, статус (для проверки заморозки архива) и название.
   */
  async knowledgeStatesByIds(
    ids: readonly string[],
  ): Promise<{ id: string; status: string; visibility: string; name: string }[]> {
    if (ids.length === 0) return [];
    return this.prisma.project.findMany({
      select: { id: true, status: true, visibility: true, name: true },
      where: { id: { in: [...new Set(ids)] } },
    });
  }

  // ===== Портальные настройки =====
  // Настройка «видимость новых проектов» удалена (#738). Таблица
  // `portal_settings` живёт в модуле «Настройки портала» (#558): здесь её
  // больше нет — модуль проектов к настройкам не ходит.
}
