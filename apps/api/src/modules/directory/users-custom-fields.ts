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
 */
export async function cardWithRefs(
  card: UserCard,
  registry: CustomFieldRegistry,
  actor: ProjectActor,
): Promise<UserCard> {
  if (Object.keys(card.customFields).length === 0) return card;
  const refs = await registry.refs(card.customFields, actor);
  return refs.length > 0 ? { ...card, customFieldRefs: refs } : card;
}
