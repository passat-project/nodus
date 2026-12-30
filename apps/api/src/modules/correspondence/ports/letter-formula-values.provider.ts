import { Inject, Injectable, Optional } from '@nestjs/common';
import type { CustomFieldValues } from '@nodus/contracts';
import type { FormulaValue } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ConditionRecordData } from '../../custom-fields/ports/condition-records.port.js';
import type {
  FormulaRecordData,
  RecordReadOptions,
} from '../../custom-fields/ports/record-values.port.js';
import {
  PROJECT_READER,
  type ProjectActor,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { canViewLetter } from '../access/letter-access.js';
import {
  hiddenProjectIdsForLetterViewer,
  isLetterHiddenBySecretProject,
} from '../access/letter-secret-project-access.js';
import type { LetterDetailRow } from '../letters/letter-row.js';
import { LetterRelationsRepository } from '../letters/letter-relations.repository.js';
import { LettersRepository } from '../letters/letters.repository.js';
import type { LetterFormulaValues } from './letter-formula-values.port.js';

/** Системные поля письма в языке формул (#632): ключи — каталог
 *  `FORMULA_SYSTEM_FIELDS` (entity `letter`). Дата — ISO-день (грамматика
 *  типа `date` в DTO письма), время — ISO 8601 UTC (I7). */
function systemOf(row: LetterDetailRow): Record<string, FormulaValue | undefined> {
  return {
    subject: row.subject,
    regNumber: row.regNumber,
    regDate: isoDate(row.regDate),
    receivedAt: row.receivedAt.toISOString(),
    correspondent: row.counterpartyId,
    theirNumber: row.theirNumber,
    theirDate: isoDate(row.theirDate),
    resolution: row.resolution,
    deadline: isoDate(row.responseDeadline),
    addressee: row.addresseeId,
    executor: row.executorId,
    resolver: row.resolverId,
  };
}

const isoDate = (value: Date | null): string | null =>
  value ? value.toISOString().slice(0, 10) : null;

/**
 * Письма как источники формул (#632, Р7/Р11): значения атрибутов и системные
 * поля письма-источника. Видимость — та же функция, что у карточки и реестра
 * (`canViewLetter`): незарегистрированное письмо доступно только канцелярии,
 * конфиденциальное — участникам и держателям права, надгробие спама (Р13) —
 * никому. Невидимое письмо = null (404 без оракула на путях актёра).
 *
 * Письмо в выборки агрегатов не входит (В1): связанные записи читаются только
 * у задач и папок, поэтому порт отдаёт одну запись. Таблицы читаются
 * репозиторием модуля (patterns.md) — прямого Prisma в порту нет.
 */
@Injectable()
export class LetterFormulaValuesProvider implements LetterFormulaValues {
  constructor(
    private readonly letters: LettersRepository,
    private readonly relations: LetterRelationsRepository,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async conditionReplies(letterId: string, tx?: TransactionClient): Promise<ConditionRecordData[]> {
    const ids = await this.relations.registeredReplyIds(letterId, tx);
    const rows = await Promise.all(ids.map((id) => this.conditionLetter(id, tx)));
    return rows.filter((row): row is ConditionRecordData => row !== null);
  }

  /** Письмо полной выборки условий (#635): без фильтра видимости — квантор
   *  «все» не врёт из-за невидимых записей; видимость фильтрует причина. */
  async conditionLetter(id: string, tx?: TransactionClient): Promise<ConditionRecordData | null> {
    const row = await this.letters.findDetailById(id, tx);
    if (!row || row.deletedAt !== null) return null;
    return {
      kind: 'letter',
      id: row.id,
      // Тема письма необязательна — у безымянного причина покажет рег. номер.
      name: row.subject ?? `№ ${row.regNumber ?? row.id}`,
      typeId: row.typeId,
      stageId: row.stageId,
      values: (row.customFields ?? {}) as CustomFieldValues,
      projectId: row.projectId,
      // Письмо не живёт в дереве: родителя и узла у него нет.
      parentId: null,
      nodeId: null,
      // Поручение из конфиденциального письма (#463) наследует видимость.
      confidential: row.confidential,
    };
  }

  /** Видимость писем — та же функция, что у карточки и реестра (#635, #464):
   *  состав обсуждения читается для конфиденциальных и незарегистрированных исходящих. */
  async visibleLetterIds(
    ids: readonly string[],
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<ReadonlySet<string>> {
    const hiddenProjects = await hiddenProjectIdsForLetterViewer(actor, this.projects, tx);
    const visible = new Set<string>();
    for (const id of ids) {
      const row = await this.letters.findDetailById(id, tx);
      if (!row || row.deletedAt !== null) continue;
      if (row.projectId && hiddenProjects.has(row.projectId)) continue;
      const needMembers =
        row.confidential || (row.direction === 'outgoing' && row.registeredAt === null);
      const members = needMembers
        ? new Set((await this.letters.participants(id, tx)).map((p) => p.userId))
        : undefined;
      if (canViewLetter(actor, row, members)) visible.add(id);
    }
    return visible;
  }

  async record(
    id: string,
    opts: RecordReadOptions = {},
    tx?: TransactionClient,
  ): Promise<FormulaRecordData | null> {
    const row = await this.letters.findDetailById(id, tx);
    if (!row || row.deletedAt !== null) return null;
    if (opts.actor) {
      if (await isLetterHiddenBySecretProject(opts.actor, row.projectId, this.projects, tx)) {
        return null;
      }
      // Состав обсуждения читается для конфиденциальных и незарегистрированных
      // исходящих — как в реестре и карточке (#464).
      const needMembers =
        row.confidential || (row.direction === 'outgoing' && row.registeredAt === null);
      const members = needMembers
        ? new Set(
            (await this.letters.participants(id, tx)).map((participant) => participant.userId),
          )
        : undefined;
      if (!canViewLetter(opts.actor, row, members)) return null;
    }
    return {
      kind: 'letter',
      id: row.id,
      values: (row.customFields ?? {}) as CustomFieldValues,
      system: systemOf(row),
      projectId: row.projectId,
      // Письмо не живёт в дереве: родителя, узла и «папки» у него нет.
      parentId: null,
      nodeId: null,
      placeId: row.typeId,
      confidential: row.confidential,
    };
  }
}
