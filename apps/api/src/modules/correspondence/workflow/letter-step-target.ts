import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  customFieldIdOfKey,
  sameCustomFieldValue,
  type CustomFieldValue,
  type StepPeople,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type {
  StepExecutor,
  StepFieldValues,
  WorkflowStepTarget,
} from '../../../core/ports/workflow-step-target.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { LetterFieldsWriter } from '../letters/letter-fields.writer.js';
import { LetterResolutionWriter } from '../letters/letter-resolution.writer.js';
import { letterRolePeople } from './letter-role-people.js';
import { LettersRepository } from '../letters/letters.repository.js';

/**
 * Цель шагов кнопок для письма (#634, ADR-0037 п.6): движок шагов меняет
 * письмо через порт `WorkflowStepTarget`, не зная его таблиц (I3). Реализацию
 * находит `WorkflowStepTargetRegistry` по `static readonly stepRecordKind`
 * (тот же приём, что адаптер маршрута по `workflowCategory`).
 *
 * Шаг пишет ОТ ИМЕНИ СИСТЕМЫ: права нажавшего на письмо не проверяются, но
 * правила данных действуют — формульная ячейка отвергается
 * `FORMULA_CELL_LOCKED`, атрибут не у типа письма и неактивный сотрудник —
 * `DomainException` реестра (нажатие откатывается целиком). Значения пишет
 * штатный писатель писем: замок строки, слияние по ключам и событие
 * `letter_updated` — как у обычной правки.
 */
@Injectable()
export class LetterStepTarget implements WorkflowStepTarget {
  static readonly stepRecordKind = 'letter' as const;
  readonly recordKind = 'letter' as const;

  constructor(
    private readonly letters: LettersRepository,
    private readonly fields: LetterFieldsWriter,
    private readonly resolution: LetterResolutionWriter,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
  ) {}

  async writeFields(
    tx: TransactionClient,
    recordId: string,
    values: StepFieldValues,
    by: StepExecutor,
  ): Promise<void> {
    // Приоритета у письма нет: шаг с таким полем — ошибка настройки, а не
    // тихий пропуск (каталог шагов общий для задач и писем). Срок письма
    // есть (#463) — он идёт писателем реквизитов резолюции.
    if (values.priority !== undefined) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Letter has no priority');
    }
    const customFields = values.customFields ?? {};
    const system = values.system ?? {};
    const hasSystem = values.deadline !== undefined || Object.keys(system).length > 0;
    if (Object.keys(customFields).length === 0 && !hasSystem) return;
    // Замок строки цели до чтения JSONB: защита от lost update при параллельных шагах.
    await this.letters.lock(tx, recordId);
    const letter = await this.letters.findDetailById(recordId, tx);
    if (!letter || letter.deletedAt != null) throw DomainException.notFound('Letter not found');
    // Системные поля письма (#463): текст резолюции, исполнитель письма,
    // расписавший, адресат и срок — единым писателем реквизитов.
    if (hasSystem) {
      await this.resolution.apply(
        tx,
        letter,
        {
          ...(values.deadline !== undefined ? { deadline: values.deadline } : {}),
          ...(system.resolution !== undefined ? { resolution: system.resolution } : {}),
          ...(system.executor !== undefined ? { executorId: system.executor } : {}),
          ...(system.resolver !== undefined ? { resolverId: system.resolver } : {}),
          ...(system.addressee !== undefined ? { addresseeId: system.addressee } : {}),
        },
        by.actorId,
      );
    }
    if (Object.keys(customFields).length === 0) return;
    // Формульная ячейка руками не пишется (решение владельца по #660): шаг
    // пишет от имени системы, но правило данных то же — 422 по РЕАЛЬНО
    // изменённым ключам (повтор того же значения ошибкой не становится).
    const current = (letter.customFields ?? {}) as Record<string, unknown>;
    const changedKeys = Object.keys(customFields).filter(
      (fieldId) => !sameCustomFieldValue(current[fieldId], customFields[fieldId]),
    );
    const locked =
      changedKeys.length > 0
        ? await this.fields.lockedFieldIds(tx, recordId, changedKeys)
        : new Set<string>();
    if (locked.size > 0) {
      throw new DomainException(
        ErrorCode.FORMULA_CELL_LOCKED,
        'Formula cell value is computed by its formula',
        { fields: [...locked] },
        422,
      );
    }
    await this.fields.applyFormulaValues(tx, {
      letterId: recordId,
      values: customFields as Record<string, CustomFieldValue | null>,
      actorId: by.actorId,
    });
  }

  /** Люди источника в контексте письма: конкретные сотрудники, атрибут
   *  «Сотрудник(и)», автор письма и роли проекта письма — только живые,
   *  в порядке источника, без дублей (контракт порта `resolvePeople`). */
  async resolvePeople(
    tx: TransactionClient,
    recordId: string,
    source: StepPeople,
  ): Promise<string[]> {
    if (source.kind === 'users') return this.activeInOrder(source.userIds, tx);
    const letter = await this.letters.findDetailById(recordId, tx);
    if (!letter || letter.deletedAt != null) return [];
    switch (source.kind) {
      case 'field': {
        const fieldId = customFieldIdOfKey(source.field);
        if (fieldId === null) return [];
        const raw = ((letter.customFields ?? {}) as Record<string, unknown>)[fieldId];
        return this.activeInOrder(userIdsOf(raw), tx);
      }
      case 'record':
        // У письма нет исполнителей: роль есть только у автора.
        return source.role === 'creator' ? this.activeInOrder([letter.createdBy], tx) : [];
      case 'project_role': {
        if (!letter.projectId) return [];
        const ids = await this.projects.usersWithRoles(letter.projectId, [source.role], tx);
        return this.activeInOrder(ids, tx);
      }
      case 'project_type_role': {
        if (!letter.projectId) return [];
        const userId = await this.projects.resolveTypeRoleUserId?.(
          letter.projectId,
          source.fieldId,
          tx,
        );
        return userId ? this.activeInOrder([userId], tx) : [];
      }
      case 'manager_of':
        // Руководителя «постановщика/ответственного» у письма нет.
        return [];
      case 'role': {
        // Роли письма (#463): адресат, исполнитель письма, расписавший,
        // наблюдатели, получатели ознакомления.
        const participants = await this.letters.participants(recordId, tx);
        return this.activeInOrder(letterRolePeople(letter, participants, source.roles), tx);
      }
    }
  }

  /** Только живые сотрудники, в порядке источника и без дублей: порт отдаёт
   *  активных без гарантий порядка (уволенный шагом не уведомляется). */
  private async activeInOrder(ids: readonly string[], tx: TransactionClient): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const active = new Set(await this.profiles.filterActiveUserIds(unique, tx));
    return unique.filter((id) => active.has(id));
  }
}

/** Значение атрибута «Сотрудник(и)» → id сотрудников (скаляр читается как один). */
function userIdsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  return typeof value === 'string' ? [value] : [];
}
