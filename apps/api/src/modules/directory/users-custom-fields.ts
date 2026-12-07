import {
  ErrorCode,
  missingRequiredOnInvite,
  type AuthUser,
  type CustomFieldValue,
  type CustomFieldValues,
  type UserCard,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectActor } from '../projects/ports/project-reader.port.js';

/**
 * Валидирует кастомные атрибуты при создании/приглашении сотрудника (#815)
 * под блокировкой реестра и проверяет заполненность обязательных при приглашении
 * атрибутов (без подстановки умолчаний — карточка сотрудника их не исполняет #814).
 * Порядок локов у вызывающего: ссылки оргструктуры → реестр → вставка user.
 */
export async function prepareCreateEmployeeFields(
  registry: CustomFieldRegistry,
  patch: Record<string, CustomFieldValue | null> | undefined,
  actor: AuthUser,
  tx: TransactionClient,
): Promise<CustomFieldValues> {
  await registry.lockRegistry(tx);
  const prepared = await registry.prepareUpdate(
    {
      current: {},
      patch: patch ?? {},
      actor,
      target: { kind: 'employee' },
    },
    tx,
  );
  const definitions = await registry.definitions({ target: { kind: 'employee' } }, tx);
  const missing = missingRequiredOnInvite(definitions, prepared.next);
  if (missing.length > 0) {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_REQUIRED,
      'Required custom fields are missing',
      {
        fields: missing.map((definition) => ({
          fieldId: definition.id,
          name: definition.name,
        })),
      },
      422,
    );
  }
  return prepared.next;
}

/**
 * Карточка сотрудника со ссылками кастомных атрибутов (#814): значения-ссылки
 * (сотрудник, подразделение, справочник, задача, письмо, проект, папка)
 * показываются именем из `customFieldRefs`, гидрированным ГЛАЗАМИ ЗРИТЕЛЯ
 * (Р3 #631): имя конфиденциальной задачи видит только тот, кому она видна,
 * id остаётся опаком. Пустые значения имён не требуют.
 *
 * Остальные ответы directory (создание, увольнение, аватар) ссылок не несут:
 * веб после мутации инвалидирует карточку и перечитывает её.
 *
 * `hydrateRefs: false` — актёр без `directory.read` (саморедактирование `/me`
 * доступно любому вошедшему): значения остаются, имена ссылок не отдаются —
 * гидрант справочника не проверяет видимость на уровне полей (#814).
 */
export async function cardWithRefs(
  card: UserCard,
  registry: CustomFieldRegistry,
  actor: ProjectActor,
  options: { hydrateRefs?: boolean } = {},
): Promise<UserCard> {
  if (Object.keys(card.customFields).length === 0) return card;
  // Осиротевшие ключи (определение удалено, а уборка-событие потерялось) не
  // отдаём наружу: карточка показывает имена только действующих определений,
  // сырой JSONB удалённого атрибута — не данные API (#814, security-аудит).
  const definitions = await registry.definitions({ target: { kind: 'employee' } });
  const known = new Set(definitions.map((definition) => definition.id));
  const customFields = Object.fromEntries(
    Object.entries(card.customFields).filter(([fieldId]) => known.has(fieldId)),
  );
  const visible: UserCard = { ...card, customFields };
  if (Object.keys(customFields).length === 0) return visible;
  if (options.hydrateRefs === false) return visible;
  const refs = await registry.refs(customFields, actor);
  return refs.length > 0 ? { ...visible, customFieldRefs: refs } : visible;
}
