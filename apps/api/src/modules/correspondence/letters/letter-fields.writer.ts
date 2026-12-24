import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  CUSTOM_FIELD_LIMITS,
  type CustomFieldValue,
  type CustomFieldValues,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
  type RegistryFieldChange,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { LetterAudienceService } from '../events/letter-audience.service.js';
import type { LetterDetailRow } from './letter-row.js';
import { LettersRepository } from './letters.repository.js';

/**
 * Кто видит письмо — адресаты адресного события формулы (#632, O4, SEC-20).
 * Для конфиденциального входящего `createdBy` (почтовый робот или создатель черновика
 * вне круга) не включается в аудиторию.
 */
export function letterAudience(
  row: Pick<LetterDetailRow, 'registrarId' | 'addresseeId' | 'createdBy'> &
    Partial<Pick<LetterDetailRow, 'direction' | 'confidential'>>,
  participants: readonly string[],
): string[] {
  const includeCreator = !(row.direction === 'incoming' && row.confidential === true);
  return [
    ...new Set([
      ...participants,
      ...(row.registrarId ? [row.registrarId] : []),
      ...(row.addresseeId ? [row.addresseeId] : []),
      ...(includeCreator ? [row.createdBy] : []),
    ]),
  ];
}

/** Значение в событии: длинный текст обрезается лимитом события (Р12). */
function eventSafeValue(value: CustomFieldValue | null): CustomFieldValue | null {
  return typeof value === 'string' && value.length > CUSTOM_FIELD_LIMITS.eventText
    ? value.slice(0, CUSTOM_FIELD_LIMITS.eventText)
    : value;
}

/**
 * Единый писатель значений атрибутов письма (#632, Р4): письма, в отличие
 * от задач, отдельного writer'а не имели — значения писались прямо из
 * валидатора окна и PATCH-сервиса. Семантики формул:
 *
 * - **формульная ячейка руками не пишется** (решение владельца по #660):
 *   `lockedFieldIds` — ключи атрибутов со своей формулой или формулой
 *   места; окно регистрации фильтрует их до записи, PATCH-сервис на
 *   попытку записи отвечает 422 FORMULA_CELL_LOCKED;
 * - **запись результата формулы** (Р4): материализация через реестр
 *   (`trusted` — значение уже отфильтровано Р7 на источниках, повторная
 *   проверка видимости актёром невозможна) + событие хоста
 *   `letter_updated` с ключами `cf.<id>` — событие уезжает обычным путём,
 *   а I3 не нарушается: `custom_fields` письма пишет его владелец.
 */
@Injectable()
export class LetterFieldsWriter {
  constructor(
    private readonly repo: LettersRepository,
    private readonly eventBus: EventBus,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly registry: CustomFieldRegistry,
    @Inject(FORMULA_CELLS) private readonly formulaCells: FormulaCells,
    @Optional() private readonly audience?: LetterAudienceService,
  ) {}

  /** Ключи формульно-заблокированных атрибутов письма (#660): значение
   *  пишет только формула — своя или привязки места. */
  async lockedFieldIds(
    tx: TransactionClient,
    letterId: string,
    fieldIds: readonly string[],
  ): Promise<Set<string>> {
    if (fieldIds.length === 0) return new Set();
    return this.formulaCells.lockedFieldIds(tx, 'letter', letterId, fieldIds);
  }

  /** Материализация вычисленных формулой значений (Р4): замок строки →
   *  слияние по ключам через реестр → запись → событие письма. Пустой
   *  результат изменений не даёт события (шум-контроль каскада, Р8). */
  async applyFormulaValues(
    tx: TransactionClient,
    args: {
      letterId: string;
      values: Record<string, CustomFieldValue | null>;
      actorId: string | null;
    },
  ): Promise<RegistryFieldChange[]> {
    return this.applyValues(tx, {
      letterId: args.letterId,
      values: args.values,
      actor: args.actorId ? { id: args.actorId, permissions: [] } : null,
      trusted: true,
      formulaWrite: true,
    });
  }

  /** Запись значений атрибутов письма под замком строки с явным режимом
   *  доверия (`trusted: false` для ручного ввода окна перехода с реальными
   *  правами актёра; `trusted: true` для формул и шагов автоматизации). */
  async applyValues(
    tx: TransactionClient,
    args: {
      letterId: string;
      values: Record<string, CustomFieldValue | null>;
      actor: { id: string; permissions: readonly string[] } | null;
      trusted: boolean;
      formulaWrite: boolean;
    },
  ): Promise<RegistryFieldChange[]> {
    if (Object.keys(args.values).length === 0) return [];
    // Read-modify-write `custom_fields` — под замком строки, как PATCH
    // карточки (#646): параллельные правки сливаются по ключам.
    await this.repo.lock(tx, args.letterId);
    const fresh = await this.repo.findDetailById(args.letterId, tx);
    if (!fresh || fresh.deletedAt !== null) return [];
    const effectiveActor = args.actor ?? { id: fresh.createdBy, permissions: [] };
    const prepared = await this.registry.prepareUpdate(
      {
        current: (fresh.customFields ?? {}) as CustomFieldValues,
        patch: args.values,
        actor: effectiveActor,
        target: { kind: 'process_type', id: fresh.typeId },
        trusted: args.trusted,
      },
      tx,
    );
    if (prepared.changes.length === 0) return [];
    await this.repo.update(tx, args.letterId, {
      customFields: prepared.next as Prisma.InputJsonValue,
    });
    const routing = this.audience ? await this.audience.routingFor(fresh, tx) : {};
    await this.eventBus.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      {
        letterId: args.letterId,
        changes: prepared.changes.map((change) => ({
          field: `cf.${change.fieldId}`,
          from: eventSafeValue(change.from),
          to: eventSafeValue(change.to),
        })),
        ...(args.formulaWrite ? { formulaWrite: true } : {}),
        ...routing,
      },
      {
        actorId: args.actor?.id ?? undefined,
        aggregateType: 'letter',
        aggregateId: args.letterId,
      },
    );
    return prepared.changes;
  }
}
