import { Inject, Injectable } from '@nestjs/common';
import { isFinalState, recordOriginSchema } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  PROCESS_CATALOG_READER,
  type CatalogStage,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { ViewerResolver, visibleTasksWhere } from '../access/task-visibility.js';
import { ResultsRepository } from '../activity/results.repository.js';
import { TasksQueryRepository } from '../tasks/tasks-query.repository.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import {
  RecordOriginsRepository,
  type OriginTaskRow,
} from '../workflow/record-origins.repository.js';
import type {
  CreatedTaskRow,
  ProjectSchemeTaskRow,
  TaskOriginReader,
  TaskOriginSource,
  TaskOriginStats,
  TaskResultSnapshot,
} from './task-origin-reader.port.js';
import type { TaskRefViewer } from './task-ref-reader.port.js';

/** Потолок строк блока «Поручения» записи-источника (#463). */
const CREATED_FROM_LIMIT = 200;

/** Потолок текста итога в блоке сообщения шага (#463, контракт блока). */
const RESULT_TEXT_LIMIT = 5000;

/**
 * Реализация read-порта «задачи, созданные из записи» (#463): происхождение
 * читается из `record_origins` (#436), видимость — та же функция, что у
 * списка и карточки задачи (`visibleTasksWhere`), стадия и итог — каталогом
 * «Процессов» (ADR-0024: FK между модулями нет). Наружу только интерфейс
 * порта; таблицы задач и происхождений читает модуль tasks.
 */
@Injectable()
export class TaskOriginReaderProvider implements TaskOriginReader {
  constructor(
    private readonly origins: RecordOriginsRepository,
    private readonly tasks: TasksRepository,
    private readonly reads: TasksQueryRepository,
    private readonly prisma: PrismaService,
    private readonly results: ResultsRepository,
    private readonly viewers: ViewerResolver,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
  ) {}

  async createdFrom(
    source: TaskOriginSource,
    viewer: TaskRefViewer,
    tx?: TransactionClient,
  ): Promise<CreatedTaskRow[]> {
    const rows = await this.origins.createdTasks(source, CREATED_FROM_LIMIT, tx);
    if (rows.length === 0) return [];
    const resolved = await this.viewers.resolve(viewer);
    const visible = await this.reads.visibleIds(
      rows.map((row) => row.id),
      visibleTasksWhere(resolved, 'all'),
    );
    const shownIds = new Set(visible);
    const shown = rows.filter((row) => shownIds.has(row.id));
    if (shown.length === 0) return [];
    const [stages, spent] = await Promise.all([
      this.catalog.stagesByIds([...new Set(shown.map((row) => row.stageId))]),
      this.tasks.spentWithSubtasks(
        shown.map((row) => row.id),
        tx,
      ),
    ]);
    const stageById = new Map(stages.map((stage) => [stage.id, stage]));
    return shown.map((row) => this.toCreatedTask(row, stageById.get(row.stageId), spent));
  }

  countCreatedFrom(source: TaskOriginSource, tx?: TransactionClient): Promise<number> {
    return this.origins.countCreated(source, tx);
  }

  participantsOfCreated(source: TaskOriginSource, tx?: TransactionClient): Promise<string[]> {
    return this.origins.participantsOfCreated(source, tx);
  }

  async originOf(taskId: string, tx?: TransactionClient): Promise<TaskOriginSource | null> {
    const row = await this.origins.originOf(taskId, tx);
    if (!row) return null;
    // Вид записи — закрытый enum контракта происхождения (#436): чужая
    // строка (аномалия данных) источником не считается.
    const kind = recordOriginSchema.shape.sourceKind.safeParse(row.sourceKind);
    return kind.success ? { kind: kind.data, id: row.sourceId } : null;
  }

  async resultSnapshot(taskId: string, tx?: TransactionClient): Promise<TaskResultSnapshot | null> {
    // Удалённая (или уже несуществующая) задача — null: блок итога писать не
    // по чему. Видимость не проверяется — её задаёт чат записи-источника.
    const task = await (tx ?? this.prisma).task.findFirst({
      where: { id: taskId, deletedAt: null },
      select: { id: true, number: true, title: true, stageId: true },
    });
    if (!task) return null;
    const [stages, result] = await Promise.all([
      this.catalog.stagesByIds([task.stageId]),
      this.results.findCurrent(taskId, tx),
    ]);
    // Стадия и итог — тем же каталогом, что строка блока «Поручения».
    const stage = stages[0];
    return {
      taskId: task.id,
      number: task.number,
      title: task.title,
      stageName: stage?.name ?? '—',
      outcome: (stage?.outcome ?? null) as TaskResultSnapshot['outcome'],
      // Текущий итог — последняя ревизия `task_results` (append-only).
      text: (result?.text ?? '').slice(0, RESULT_TEXT_LIMIT),
    };
  }

  /** Агрегаты всех живых поручений записи (всего, завершено, часы с подзадачами, #465). */
  async statsForSource(source: TaskOriginSource, tx?: TransactionClient): Promise<TaskOriginStats> {
    const rows = await this.origins.createdTasks(source, 5000, tx);
    if (rows.length === 0) return { total: 0, closed: 0, spentMinutes: 0 };
    const spent = await this.tasks.spentWithSubtasks(
      rows.map((row) => row.id),
      tx,
    );
    let closed = 0;
    let spentMinutes = 0;
    for (const row of rows) {
      if (isFinalState(row.systemState as Parameters<typeof isFinalState>[0])) closed += 1;
      spentMinutes += spent.get(row.id) ?? row.spentMinutes;
    }
    return { total: rows.length, closed, spentMinutes };
  }

  /** Поднимается от задачи к родителям (до 16 уровней) в поисках происхождения `letter` (#465). */
  async rootLetterOriginOf(taskId: string, tx?: TransactionClient): Promise<string | null> {
    let currentId: string | null = taskId;
    const seen = new Set<string>();
    const db = tx ?? this.prisma;
    for (let depth = 0; depth < 16 && currentId; depth += 1) {
      if (seen.has(currentId)) return null;
      seen.add(currentId);
      const origin = await this.originOf(currentId, tx);
      if (origin?.kind === 'letter') return origin.id;
      const task: { parentId: string | null } | null = await db.task.findUnique({
        where: { id: currentId },
        select: { parentId: true },
      });
      currentId = task?.parentId ?? null;
    }
    return null;
  }

  /** Все живые задачи проекта с их происхождением в схеме и метаданными стадии (#38). */
  async projectSchemeTasks(
    projectId: string,
    tx?: TransactionClient,
  ): Promise<ProjectSchemeTaskRow[]> {
    const db = tx ?? this.prisma;
    const tasks = await db.task.findMany({
      where: { projectId, deletedAt: null },
      select: {
        id: true,
        number: true,
        title: true,
        typeId: true,
        nodeId: true,
        stageId: true,
        systemState: true,
        assigneeId: true,
        confidential: true,
        customFields: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (tasks.length === 0) return [];
    const taskIds = tasks.map((t) => t.id);
    const [origins, stages] = await Promise.all([
      db.recordOrigin.findMany({
        where: { taskId: { in: taskIds }, ownerKind: 'scheme' },
        select: { taskId: true, ownerId: true, stepId: true, valueKey: true },
      }),
      this.catalog.stagesByIds([...new Set(tasks.map((t) => t.stageId))], tx),
    ]);
    const originByTask = new Map(origins.map((o) => [o.taskId, o] as const));
    const stageById = new Map(stages.map((s) => [s.id, s] as const));
    return tasks.map((t) => {
      const orig = originByTask.get(t.id);
      const stage = stageById.get(t.stageId);
      return {
        id: t.id,
        number: t.number,
        title: t.title,
        typeId: t.typeId,
        nodeId: t.nodeId,
        stageId: t.stageId,
        stageName: stage?.name ?? '—',
        stageSortOrder: stage?.sortOrder ?? 0,
        systemState: t.systemState,
        outcome: (stage?.outcome ?? null) as ProjectSchemeTaskRow['outcome'],
        assigneeId: t.assigneeId,
        confidential: Boolean(t.confidential),
        customFields:
          t.customFields !== null && typeof t.customFields === 'object'
            ? (t.customFields as Record<string, unknown>)
            : {},
        originCardId: orig?.ownerId ?? null,
        originStepId: orig?.stepId ?? null,
        originValueKey: orig?.valueKey ?? null,
        createdAt: t.createdAt,
      };
    });
  }

  /** Строка задачи → строка порта: стадия каталогом, время — с поддеревом. */
  private toCreatedTask(
    row: OriginTaskRow,
    stage: CatalogStage | undefined,
    spent: ReadonlyMap<string, number>,
  ): CreatedTaskRow {
    return {
      id: row.id,
      number: row.number,
      title: row.title,
      typeId: row.typeId,
      stageId: row.stageId,
      // Стадия живого маршрута в каталоге есть всегда; «—» — как у DTO.
      stageName: stage?.name ?? '—',
      stageColor: stage?.color ?? null,
      systemState: row.systemState,
      outcome: (stage?.outcome ?? null) as CreatedTaskRow['outcome'],
      assigneeId: row.assigneeId,
      deadline: row.deadline?.toISOString() ?? null,
      spentMinutes: row.spentMinutes,
      spentWithSubtasks: spent.get(row.id) ?? row.spentMinutes,
      hasResult: row.resultCount > 0,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
