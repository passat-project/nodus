import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  ErrorCode,
  sameCustomFieldValue,
  type CustomFieldValue,
  type CustomFieldValues,
  type ProjectRole,
  type TransitionFormInput,
  type WorkflowActorRole,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type {
  WorkflowActor,
  WorkflowActorSubject,
  WorkflowEntityAdapter,
  WorkflowEntityStage,
  WorkflowFormApplied,
  WorkflowGateFacts,
  WorkflowStageChangeMeta,
} from '../../../core/ports/workflow-entity.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { LettersRepository } from '../letters/letters.repository.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { NumberTarget } from '../../custom-fields/ports/number-host.port.js';
import { LetterFieldsWriter } from '../letters/letter-fields.writer.js';
import type { LetterDetailRow } from '../letters/letter-row.js';
import { LetterResolutionWriter } from '../letters/letter-resolution.writer.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { LetterFormApplier } from './letter-form.applier.js';
import { LetterOutgoingFormApplier } from './letter-outgoing-form.applier.js';
import {
  TASK_FIELDS,
  deadlineDiff,
  participantDiff,
  resolutionChangeOf,
  scalarDiff,
} from './letter-form-fields.js';
import { letterRolePeople, letterRolesOf } from './letter-role-people.js';
import { LetterStageMover } from './letter-stage.mover.js';

/** Пачка фонового переноса писем (как у задач: своя транзакция на пачку). */
const MIGRATION_BATCH = 50;

/**
 * Адаптер письма для движка «Процессы» (#55, Р1/Р6, ADR-0024): движок не
 * знает таблиц писем — роли, факты и запись смены стадии отдаёт этот класс.
 * Роли письма (#463) — общий словарь `letterRolePeople`: регистратор,
 * адресат, исполнитель письма, расписавший, участник обсуждения,
 * наблюдатель, получатель ознакомления и автор (только у исходящих).
 */
@Injectable()
export class LetterWorkflowAdapter implements WorkflowEntityAdapter {
  static readonly workflowCategory = 'letter';
  readonly category = 'letter';

  constructor(
    private readonly letters: LettersRepository,
    private readonly applier: LetterFormApplier,
    private readonly mover: LetterStageMover,
    private readonly txRunner: TransactionRunner,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    private readonly events: EventBus,
    private readonly resolution: LetterResolutionWriter,
    private readonly fields: LetterFieldsWriter,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    // Сбор отметок «Кнопку жмут несколько» (#463) — цикл раунда в движке
    // «Процессы», письмо даёт категорию и хост `LetterPressHost`.
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    // Исходящие секции окон переходов (#464: подпись, отправка, зеркало round).
    @Optional() private readonly outgoingApplier?: LetterOutgoingFormApplier,
  ) {}

  async lock(tx: TransactionClient, letterId: string): Promise<void> {
    await this.letters.lock(tx, letterId);
  }

  async subject(
    tx: TransactionClient,
    letterId: string,
    actor: WorkflowActor,
  ): Promise<WorkflowActorSubject> {
    const letter = await this.letters.findDetailById(letterId, tx);
    if (!letter) throw DomainException.notFound('Letter not found');
    const participants = await this.letters.participants(letterId, tx);
    // Роли актора — тот же словарь, что «люди роли» у шагов (#463).
    const roles = new Set<string>(letterRolesOf(letter, participants, actor.id));
    const definitions = await this.customFields.definitions(
      { target: { kind: 'process_type', id: letter.typeId } },
      tx,
    );
    // Роли актора в проекте письма (#635): политика обхода проверок. Письмо
    // без проекта (обычный случай) — ролей нет.
    const projectRoles = letter.projectId
      ? new Set(
          (await this.projects.rolesIn(actor.id, [letter.projectId], tx))[letter.projectId] ?? [],
        )
      : new Set<ProjectRole>();
    // Коллективная кнопка письма (#463, «Ознакомлен»; #464, «Согласовать»/«Подписать»):
    // та, которую актор вправе нажать сейчас, наличие открытого раунда и участие в нём.
    const pressTransitionIds = await this.press.submittableTransitionIds(
      tx,
      'letter',
      letterId,
      actor.id,
    );
    const pressRoundExists = await this.press.hasOpenRound(tx, 'letter', letterId);
    const inOpenPress =
      pressRoundExists && this.press.isParticipantInOpenRound
        ? await this.press.isParticipantInOpenRound(tx, 'letter', letterId, actor.id)
        : false;
    return {
      workflowId: letter.workflowId,
      typeId: letter.typeId,
      stageId: letter.stageId,
      roles,
      bypassConditions: false,
      // Расписавший проходит гейт с причиной (#463: «Закрыто: ответ
      // направлен» без зарегистрированного ответа) — он принял решение.
      canOverrideGates: roles.has('resolver'),
      actsWithoutConditions: false,
      projectRoles,
      ...(pressTransitionIds.size > 0 ? { pressTransitionIds } : {}),
      pressRoundExists,
      inOpenPress,
      facts: this.factsOf(
        letter,
        participants,
        definitions.map((d) => d.id),
      ),
    };
  }

  /** Люди ролей письма (#463, ADR-0026 п.2) — обратная сторона
   *  `subject().roles`: держатели «требует моего действия» и источник сбора
   *  `role`. Только действующие сотрудники: уволенный кнопку не ждёт. */
  async peopleOfRoles(
    tx: TransactionClient,
    letterId: string,
    roles: readonly string[],
  ): Promise<string[]> {
    const letter = await this.letters.findDetailById(letterId, tx);
    if (!letter) return [];
    const participants = await this.letters.participants(letterId, tx);
    const people = letterRolePeople(letter, participants, roles as readonly WorkflowActorRole[]);
    if (people.length === 0) return [];
    const active = new Set(await this.profiles.filterActiveUserIds(people, tx));
    return people.filter((userId) => active.has(userId));
  }

  /** Ожидающие отметки открытого сбора (#463, ADR-0026 п.2): от них движок
   *  ждёт кнопку «Ознакомлен», поэтому они — держатели «требует моего
   *  действия». «По очереди» — ждёт только первый (как
   *  `submittableTransitionIds`); завершённый раунд ждущих не даёт.
   *  Читается портом `WORKFLOW_PRESS` — таблиц раундов письмо не знает (I3). */
  async pressWaiting(tx: TransactionClient, letterId: string): Promise<string[]> {
    const letter = await this.letters.findDetailById(letterId, tx);
    if (!letter) return [];
    const view = await this.press.viewForRecord(
      'letter',
      letterId,
      letter.stageId,
      letter.createdBy,
      false,
      tx,
    );
    if (!view || view.completed) return [];
    const waiting = view.entries
      .filter((entry) => entry.state === 'waiting' || entry.state === 'returned')
      .sort((a, b) => a.order - b.order);
    return (view.order === 'sequential' ? waiting.slice(0, 1) : waiting).map(
      (entry) => entry.userId,
    );
  }

  async applyForm(
    tx: TransactionClient,
    letterId: string,
    actor: WorkflowActor,
    input: TransitionFormInput,
  ): Promise<WorkflowFormApplied> {
    const fields = input.fields ?? {};
    // Задачные поля окно письма не применяет — ошибка настройки (422), а не
    // тихий пропуск. Поля письма (#463) и атрибуты — применяются ниже.
    const unexpected = TASK_FIELDS.filter((key) => fields[key] !== undefined);
    if (unexpected.length > 0) {
      throw new DomainException(
        ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
        'Letter window does not accept task fields',
        { unexpected: unexpected.map((key) => `fields.${key}`), missing: [] },
      );
    }
    const letter = await this.letters.findDetailById(letterId, tx);
    if (!letter) throw DomainException.notFound('Letter not found');
    // Сначала раздел «Регистрация» (как раньше), затем «Поля»: окно
    // регистрации могло сменить проект и адресата — дифф полей считается по
    // свежей строке. Комментарий окна применяет движок (`meta.comment`).
    const applied = await this.applier.apply(tx, letter, actor, input);
    const formFields: WorkflowFormApplied['fields'] = { ...applied.fields };
    const change = resolutionChangeOf(fields);
    const windowFields = fields.customFields ?? {};
    const hasChange = Object.keys(change).length > 0;
    const hasAttributes = Object.keys(windowFields).length > 0;
    const fresh =
      hasChange || hasAttributes
        ? ((await this.letters.findDetailById(letterId, tx)) ?? letter)
        : letter;
    if (hasChange) {
      const before = await this.letters.participants(letterId, tx);
      const currentOf = (role: string): string[] =>
        before.filter((participant) => participant.role === role).map((p) => p.userId);
      participantDiff(formFields, 'observerIds', currentOf('observer'), change.observerIds);
      participantDiff(formFields, 'readerIds', currentOf('reader'), change.readerIds);
      scalarDiff(formFields, 'resolution', fresh.resolution, change.resolution);
      scalarDiff(formFields, 'executorId', fresh.executorId, change.executorId);
      scalarDiff(formFields, 'addresseeId', fresh.addresseeId, change.addresseeId);
      scalarDiff(formFields, 'projectId', fresh.projectId, change.projectId);
      deadlineDiff(formFields, fresh.responseDeadline, change.deadline);
      await this.resolution.apply(tx, fresh, change, actor.id);
    }
    // Атрибуты окна — штатный писатель значений письма (#632, Р4): замок
    // строки, слияние по ключам и событие `letter_updated` с `cf.<id>`.
    // Формульная ячейка руками не пишется (#660): окно перехода — ручной
    // ввод, поэтому реально изменённый формульный ключ — 422, а не тихий
    // пропуск (окно регистрации по решению #660 пропускает молча).
    if (hasAttributes) {
      const current = (fresh.customFields ?? {}) as Record<string, unknown>;
      const changedKeys = Object.keys(windowFields).filter(
        (key) => !sameCustomFieldValue(current[key], windowFields[key]),
      );
      const locked =
        changedKeys.length > 0
          ? await this.fields.lockedFieldIds(tx, letterId, changedKeys)
          : new Set<string>();
      if (locked.size > 0) {
        throw new DomainException(
          ErrorCode.FORMULA_CELL_LOCKED,
          'Formula cell value is computed by its formula',
          { fields: [...locked] },
          422,
        );
      }
      const written = await this.fields.applyFormulaValues(tx, {
        letterId,
        values: windowFields as Record<string, CustomFieldValue | null>,
        actorId: actor.id,
      });
      for (const item of written) {
        formFields[`cf.${item.fieldId}`] = { from: item.from, to: item.to };
      }
    }
    // Исходящие секции окна перехода (#464): подтверждение подписи,
    // отправка по почте / иным способом и зеркалирование `approvers`/`signers`.
    if (this.outgoingApplier) {
      const latest = (await this.letters.findDetailById(letterId, tx)) ?? fresh;
      await this.outgoingApplier.apply(
        tx,
        latest,
        actor,
        input,
        formFields,
        Object.keys(windowFields),
      );
    }
    return { ...applied, fields: formFields };
  }

  async applyStage(
    tx: TransactionClient,
    letterId: string,
    target: WorkflowEntityStage,
    actorId: string | null,
    meta: WorkflowStageChangeMeta,
  ): Promise<void> {
    const letter = await this.letters.findDetailById(letterId, tx);
    if (!letter) throw DomainException.notFound('Letter not found');
    await this.mover.apply(tx, letter, target, actorId, meta);
    // Вход в стадию с коллективной кнопкой (#463, «Ознакомление»): раунд и
    // снимок состава стартуют той же транзакцией, что и смена стадии; выход
    // из такой стадии закрывает открытый раунд (как у задачи).
    await this.press.ensureForStage(tx, 'letter', letterId, {
      notify: true,
      actorId,
      ...(meta.pressReturnUserIds ? { returnUserIds: meta.pressReturnUserIds } : {}),
    });
  }

  countByStages(stageIds: readonly string[]): Promise<Record<string, number>> {
    return this.letters.countByStages(stageIds);
  }

  /** Перенос писем архивированной стадии (публикация/смена группы стадии). */
  async migrateStage(fromStageId: string, toStage: WorkflowEntityStage): Promise<number> {
    let moved = 0;
    let afterId: string | null = null;
    for (;;) {
      const batch = await this.letters.byStagePage(fromStageId, afterId, MIGRATION_BATCH);
      if (batch.length === 0) return moved;
      for (const row of batch) {
        await this.txRunner.run(async (tx) => {
          const letter = await this.letters.findDetailById(row.id, tx);
          if (!letter || letter.stageId !== fromStageId) return;
          // Имя исходной стадии не передаём: у миграции его нет под рукой,
          // а UUID в поле имени попал бы в историю (код-ревью #55).
          await this.mover.apply(tx, letter, toStage, null, {
            transitionId: null,
            cause: 'workflow_migration',
            transitionName: 'Перенос статуса',
          });
          // Перенесённое письмо могло попасть в стадию с коллективной
          // кнопкой — раунд стартует так же, как при обычном переходе (#463).
          await this.press.ensureForStage(tx, 'letter', letter.id);
        });
        moved += 1;
      }
      afterId = batch[batch.length - 1]!.id;
      if (batch.length < MIGRATION_BATCH) return moved;
    }
  }

  restateStage(stageId: string, systemState: string): Promise<number> {
    return this.letters.restateStage(stageId, systemState);
  }

  /** Факты писем (#55, #463): гейты задачи нейтральны; срок письма живой,
   *  заполненность полей категории — по строке письма и ролям участников. */
  private factsOf(
    letter: LetterDetailRow,
    participants: readonly { userId: string; role: string }[],
    activeCustomFieldIds: readonly string[],
  ): WorkflowGateFacts {
    return {
      stageId: letter.stageId,
      acceptRequired: false,
      creatorIsAssignee: false,
      openSubtasks: 0,
      reviewSubtasks: 0,
      checklistDone: 0,
      checklistTotal: 0,
      spentMinutes: 0,
      description: '',
      deadline: letter.responseDeadline,
      assigneeId: null,
      plannedMinutes: null,
      hasResult: false,
      resultFileCount: 0,
      customFields: (letter.customFields ?? {}) as CustomFieldValues,
      activeCustomFieldIds: new Set(activeCustomFieldIds),
      filledFields: {
        resolution: Boolean(letter.resolution),
        executor: Boolean(letter.executorId),
        project: Boolean(letter.projectId),
        // Получатели ознакомления — строки участников роли `reader` (#463).
        readers: participants.some((participant) => participant.role === 'reader'),
        addressee: Boolean(letter.addresseeId),
      },
    };
  }

  async numberTarget(tx: TransactionClient, letterId: string): Promise<NumberTarget> {
    const letter = await this.letters.findDetailById(letterId, tx);
    if (!letter) throw DomainException.notFound('Letter not found');
    const contexts = letter.projectId
      ? await this.projects.numberContext([letter.projectId], [], tx)
      : { projects: [], nodes: [] };
    const project = contexts.projects[0];
    return {
      host: 'letter',
      typeId: letter.typeId,
      folders: [],
      projectId: project?.id ?? null,
      portfolioId: project?.portfolioId ?? null,
      projectTypeId: project?.typeId ?? null,
      parentTaskId: null,
      sources: {
        self: (letter.customFields ?? {}) as Record<string, unknown>,
        project: project?.values ?? null,
      },
    };
  }

  async applyNumbers(
    tx: TransactionClient,
    letterId: string,
    actorId: string,
    numbers: Readonly<Record<string, string>>,
  ): Promise<void> {
    const letter = await this.letters.findDetailById(letterId, tx);
    if (!letter) return;
    const next = { ...((letter.customFields ?? {}) as Record<string, unknown>), ...numbers };
    await this.letters.update(tx, letterId, { customFields: next as never });
    await this.events.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      {
        letterId,
        changes: Object.entries(numbers).map(([fieldId, display]) => ({
          field: `cf.${fieldId}`,
          from: null,
          to: display,
        })),
      },
      { actorId, aggregateType: 'letter', aggregateId: letterId },
    );
  }
}
