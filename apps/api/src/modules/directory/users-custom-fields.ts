import type { UserCard } from '@nodus/contracts';

import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectActor } from '../projects/ports/project-reader.port.js';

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
