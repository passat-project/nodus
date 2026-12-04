import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  creationSlots,
  customFieldIdOfKey,
  effectiveCreationForm,
  ErrorCode,
  isCreationValueFilled,
  OUTGOING_FIELD_IDS,
  type AuthUser,
  type CreateOutgoingLetterBody,
  type CustomFieldValues,
  type LetterDetail,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  COUNTERPARTY_READER,
  type CounterpartyReader,
} from '../../crm/ports/counterparty-reader.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { canRegisterLetters, canViewLetter } from '../access/letter-access.js';
import { LetterFieldsValidator } from './letter-fields.validator.js';
import { LetterFormulaService } from './letter-formula.service.js';
import { dateOnly } from './letter-refs.js';
import { LetterRelationsRepository } from './letter-relations.repository.js';
import { LettersQueryService } from './letters-query.service.js';
import { LettersRepository } from './letters.repository.js';

/** Собирает тему ответа по входящему: «На № … от … . <тема>» без лишних разделителей. */
function buildReplySubject(target: {
  theirNumber: string | null;
  regNumber: string | null;
  theirDate: Date | null;
  regDate: Date | null;
  subject: string | null;
}): string {
  const num = target.theirNumber?.trim() || target.regNumber?.trim() || '';
  const dt = dateOnly(target.theirDate ?? target.regDate) ?? '';
  const prefix = num && dt ? `На № ${num} от ${dt}` : num ? `На № ${num}` : '';
  const base = target.subject?.trim() ?? '';
  const combined = prefix && base ? `${prefix}. ${base}` : prefix || base;
  return combined.slice(0, 500);
}

/** Извлекает дедуплицированный список UUID согласующих и подписантов из атрибутов письма. */
export function roundParticipantIdsFromCustomFields(
  customFields: Record<string, unknown> | null | undefined,
): string[] {
  if (!customFields) return [];
  const ids = new Set<string>();
  for (const fieldId of [OUTGOING_FIELD_IDS.approvers, OUTGOING_FIELD_IDS.signers]) {
    const raw = customFields[fieldId];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string' && item.length > 0) ids.add(item);
      }
    }
  }
  return [...ids];
}

/**
 * Создание исходящего письма (#464):
 * - создание нового исходящего или ответа на зарегистрированное входящее
 *   (с наследованием корреспондента, подписанта, проекта, темы, связи
 *   `reply_to` и обязательной конфиденциальности);
 * - применение опубликованной `creation`-формы типа (скрытые пресеты и
 *   обязательные поля — общая грамматика с редактором «Процессов»).
 */
@Injectable()
export class LettersOutgoingService {
  constructor(
    private readonly repo: LettersRepository,
    private readonly relations: LetterRelationsRepository,
    private readonly query: LettersQueryService,
    private readonly validator: LetterFieldsValidator,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(COUNTERPARTY_READER) private readonly counterparties: CounterpartyReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Optional() private readonly letterFormulas?: LetterFormulaService,
  ) {}

  /** `POST /letters/outgoing` — создать черновик исходящего или ответ на входящее. */
  async create(user: AuthUser, body: CreateOutgoingLetterBody): Promise<LetterDetail> {
    const type = await this.resolveOutgoingType(user, body.typeId);
    const stages = await this.catalog.liveStages(type.workflowId);
    const initial = stages.find((stage) => stage.isInitial);
    if (!initial) throw new DomainException(ErrorCode.CONFLICT, 'Workflow has no initial stage');

    const replyTarget = body.replyToLetterId
      ? await this.resolveReplyTarget(user, body.replyToLetterId)
      : null;

    let counterpartyId: string | null =
      body.counterpartyId !== undefined
        ? body.counterpartyId
        : (replyTarget?.counterpartyId ?? null);
    const signerId: string | null =
      body.signerId !== undefined
        ? body.signerId
        : replyTarget && counterpartyId === replyTarget.counterpartyId
          ? replyTarget.signerId
          : null;
    let projectId: string | null =
      body.projectId !== undefined ? body.projectId : (replyTarget?.projectId ?? null);
    let confidential: boolean = replyTarget?.confidential ? true : (body.confidential ?? false);
    const subject: string | null =
      body.subject !== undefined
        ? body.subject
        : replyTarget
          ? buildReplySubject(replyTarget)
          : null;
    const rawCustomFields: CustomFieldValues = { ...(body.customFields ?? {}) };

    // Применяем опубликованную форму создания типа (скрытые пресеты и обязательность).
    const form = effectiveCreationForm(type.creationForm, 'letter');
    const missingRequired: string[] = [];
    for (const slot of creationSlots(form)) {
      const cfId = customFieldIdOfKey(slot.key);
      if (slot.preset !== null) {
        if (slot.key === 'counterparty' && typeof slot.preset === 'string') {
          counterpartyId = slot.preset;
        } else if (slot.key === 'project' && typeof slot.preset === 'string') {
          projectId = slot.preset;
        } else if (slot.key === 'confidential' && typeof slot.preset === 'boolean') {
          confidential = replyTarget?.confidential ? true : slot.preset;
        } else if (cfId !== null) {
          rawCustomFields[cfId] = slot.preset as CustomFieldValues[string];
        }
        continue;
      }
      if (!slot.required || slot.key === 'mainDocument' || slot.key === 'attachments') continue;
      const value =
        slot.key === 'counterparty'
          ? counterpartyId
          : slot.key === 'signer'
            ? signerId
            : slot.key === 'project'
              ? projectId
              : slot.key === 'replyTo'
                ? (replyTarget?.id ?? null)
                : cfId !== null
                  ? rawCustomFields[cfId]
                  : undefined;
      if (!isCreationValueFilled(slot.key, value)) missingRequired.push(slot.key);
    }
    if (missingRequired.length > 0) {
      throw new DomainException(
        ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED,
        'Required creation fields missing',
        { fields: missingRequired },
      );
    }

    if (counterpartyId) {
      const ref = await this.counterparties.activeRef(counterpartyId);
      if (!ref) {
        throw new DomainException(ErrorCode.LETTER_REGISTRATION_INVALID, 'Counterparty not found', {
          field: 'counterpartyId',
          reason: 'not_found',
        });
      }
    }
    if (signerId) {
      if (!counterpartyId) {
        throw new DomainException(
          ErrorCode.LETTER_REGISTRATION_INVALID,
          'Signer requires counterparty',
          { field: 'signerId', reason: 'not_of_counterparty' },
        );
      }
      const contact = await this.counterparties.activeContact(counterpartyId, signerId);
      if (!contact) {
        throw new DomainException(
          ErrorCode.LETTER_REGISTRATION_INVALID,
          'Signer does not belong to counterparty',
          { field: 'signerId', reason: 'not_of_counterparty' },
        );
      }
    }
    if (projectId) {
      // Не-канцелярия не может привязать письмо к невидимому секретному проекту
      // (security #464: закрывает оракул перебора UUID); наследуемый от родителя
      // проект проверяется мягко через `assertProjectAttachable`.
      if (!canRegisterLetters(user) && projectId !== replyTarget?.projectId) {
        await this.projects.assertTaskProjectVisible(user, projectId);
      } else {
        await this.projects.assertProjectAttachable(projectId);
      }
      await this.validator.assertProjectAllowsType(type.id, projectId);
    }

    const preparedCustomFields = await this.customFields.prepareCreate({
      input: rawCustomFields,
      authorId: user.id,
      actor: user,
      target: { kind: 'process_type', id: type.id },
    });
    const roundUsers = roundParticipantIdsFromCustomFields(preparedCustomFields);
    // BIZ-06.1 (решение A1): в секретном проекте автор и участники раунда обязаны быть его участниками.
    if (projectId) {
      await this.validator.assertSecretProjectMembers?.(projectId, [user.id, ...roundUsers]);
    }

    const letterId = randomUUID();
    await this.txRunner.run(async (tx) => {
      await this.repo.create(tx, {
        id: letterId,
        typeId: type.id,
        workflowId: type.workflowId,
        stageId: initial.id,
        systemState: initial.systemState,
        stageOutcome: initial.outcome ?? null,
        direction: 'outgoing',
        source: 'manual',
        createdBy: user.id,
        receivedAt: new Date(),
        subject,
        counterpartyId,
        signerId,
        projectId,
        confidential,
        customFields: preparedCustomFields as Prisma.InputJsonValue,
      });
      if (replyTarget) {
        await this.relations.linkRelation(tx, {
          letterId,
          relatedLetterId: replyTarget.id,
          kind: 'reply_to',
          source: 'manual',
        });
      }
      if (roundUsers.length > 0) {
        await this.repo.replaceParticipants(tx, letterId, 'round', roundUsers);
      }
      // BIZ-08: материализуем формулы привязки типа сразу при создании исходящего письма.
      await this.letterFormulas?.materializeBindings(tx, user.id, letterId, type.id);
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
        {
          letterId,
          typeId: type.id,
          direction: 'outgoing',
          source: 'manual',
          subject,
          fileIds: [],
          // Черновик исходящего виден только автору и выбранным участникам раунда (#465).
          audience: [...new Set([user.id, ...roundUsers])],
        },
        { actorId: user.id, aggregateType: 'letter', aggregateId: letterId },
      );
    });
    return this.query.detail(user, letterId);
  }

  /** Резолв типа исходящего: явный `typeId` или системный `letter-outgoing`. */
  private async resolveOutgoingType(user: AuthUser, typeId?: string) {
    let resolvedId = typeId;
    if (!resolvedId) {
      const def = await this.catalog.resolveTypeByCode('letter-outgoing', { category: 'letter' });
      if (!def) {
        throw new DomainException(ErrorCode.CONFLICT, 'Default outgoing letter type not found');
      }
      resolvedId = def.id;
    }
    const type = await this.catalog.resolveType(resolvedId, {
      category: 'letter',
      requireCreatable: true,
      actorId: user.id,
    });
    if (type.direction !== 'outgoing') {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Selected process type is not an outgoing letter type',
      );
    }
    return type;
  }

  /** Цель ответа: видимое зарегистрированное письмо (иначе 404/422 без оракула). */
  private async resolveReplyTarget(user: AuthUser, letterId: string) {
    const row = await this.repo.findDetailById(letterId);
    if (!row || row.deletedAt !== null) throw DomainException.notFound('Reply target not found');
    const needMembers = row.confidential || row.direction === 'outgoing';
    const members = needMembers
      ? new Set((await this.repo.participants(letterId)).map((p) => p.userId))
      : undefined;
    if (!canViewLetter(user, row, members)) {
      throw DomainException.notFound('Reply target not found');
    }
    if (row.registeredAt === null) {
      throw new DomainException(
        ErrorCode.LETTER_RELATION_INVALID,
        'Reply target is not registered',
        { field: 'replyToLetterId', reason: 'not_registered' },
      );
    }
    return row;
  }
}
