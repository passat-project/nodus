import { Inject, Injectable } from '@nestjs/common';
import {
  customFieldIdOfKey,
  type CreateTasksPickSource,
  type CustomFieldDefinition,
  type CustomFieldValue,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../../../core/ports/org-structure.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../../core/ports/user-profile.port.js';
import {
  LETTER_REF_READER,
  type LetterRefReader,
} from '../../../correspondence/ports/letter-ref-reader.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../../custom-fields/ports/custom-field-registry.port.js';
import type { ConditionRecordData } from '../../../custom-fields/ports/condition-records.port.js';
import {
  DICTIONARY_READER,
  type DictionaryReader,
} from '../../../dictionaries/ports/dictionary-reader.port.js';
import type { ProjectActor } from '../../../projects/ports/project-reader.port.js';
import {
  NODE_REF_READER,
  type NodeRefReader,
} from '../../../projects/ports/node-ref-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../../../tasks/ports/task-ref-reader.port.js';

/** Вариант галочки окна дозаполнения (#436): значение и его подпись. */
export interface PickOption {
  value: string;
  label: string;
}

/** Потолок вариантов окна (#436): больше — обрезаем с сохранением порядка,
 *  а не роняем окно. Список — подсказка человеку, а не выборка движка. */
export const PICK_OPTIONS_LIMIT = 50;

/** Значение атрибута как список id: одиночное — сам id, список — как есть. */
function scalarIds(value: CustomFieldValue): string[] {
  return Array.isArray(value) ? value : [String(value)];
}

/**
 * Варианты галочек режима «по задаче на каждое отмеченное» (#436): откуда
 * окно берёт список — подразделения, перечисленные в шаге, или значения поля
 * исходной записи. Модули-владельцы читаются только через порты (I3),
 * видимость — та же, что у карточек: невидимая нажавшему запись в галочки не
 * попадает.
 *
 * Правила источников: сотрудники — действующие; варианты справочника —
 * действующие плюс те, что уже стоят в записи (архивный вариант не должен
 * молча исчезнуть из окна); ссылки на записи — существующие и видимые.
 *
 * Источник `employees` (#463) списка не отдаёт вовсе: сотрудников нажавший
 * выбирает сам, поэтому проверяются присланные значения (`pickedOf`).
 */
@Injectable()
export class StepPickOptions {
  constructor(
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(DICTIONARY_READER) private readonly dictionaries: DictionaryReader,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly registry: CustomFieldRegistry,
    @Inject(TASK_REF_READER) private readonly tasks: TaskRefReader,
    @Inject(LETTER_REF_READER) private readonly letters: LetterRefReader,
    @Inject(NODE_REF_READER) private readonly nodes: NodeRefReader,
  ) {}

  /** Варианты источника у записи: `value` — то, что уйдёт ключом задачи
   *  (`origin.valueKey`), `label` — то, что увидит человек. */
  async options(
    tx: TransactionClient,
    source: ConditionRecordData,
    pick: CreateTasksPickSource,
    actor: ProjectActor,
  ): Promise<PickOption[]> {
    if (pick.kind === 'departments') {
      // Подразделения — перечисленные в шаге (смежники этой работы), а не вся
      // оргструктура; порядок — порядок шага, архивные и удалённые пропущены.
      const refs = await this.org.departmentRefs(pick.ids, tx);
      const byId = new Map(refs.map((ref) => [ref.id, ref]));
      return [...new Set(pick.ids)].flatMap((id) => {
        const ref = byId.get(id);
        return ref?.isActive ? [{ value: ref.id, label: ref.name }] : [];
      });
    }
    // Сотрудников нажавший выбирает сам (#463): готового списка окну не
    // отдаём — проверяются присланные значения (`pickedOf`).
    if (pick.kind === 'employees') return [];
    const definition = await this.definitionOf(pick.field, tx);
    if (!definition) return [];
    const value = source.values[definition.id];
    if (value === undefined || value === null) return [];
    const ids = scalarIds(value);
    return (await this.labelsOf(definition, ids, actor, tx)).slice(0, PICK_OPTIONS_LIMIT);
  }

  /** Варианты источника по присланным значениям (#463, источник `employees`):
   *  окно список не показывает, поэтому нажатие проверяет свои значения —
   *  действующие сотрудники с именами, без дублей, в порядке присланных, не
   *  больше потолка окна. Уволенный или неизвестный id в варианты не попадает:
   *  шаг откажет `step_input_missing`, как на чужом значении. */
  async pickedOf(tx: TransactionClient, values: readonly string[]): Promise<PickOption[]> {
    const ids = [...new Set(values)].slice(0, PICK_OPTIONS_LIMIT);
    return ids.length > 0 ? this.userOptions(ids, tx) : [];
  }

  /** Руководители подразделений пачкой (#436): исполнитель задачи «отмеченному
   *  подразделению». Тот же порт, что у галочек: шаг создания задач получает его
   *  этим сервисом, своего чтения оргструктуры не заводит. */
  headsOf(departmentIds: readonly string[], tx: TransactionClient): Promise<Map<string, string>> {
    return this.org.headsOf(departmentIds, tx);
  }

  /** Определение атрибута по ключу `cf.<uuid>`; нет у реестра — источник пуст. */
  private async definitionOf(
    field: string,
    tx: TransactionClient,
  ): Promise<CustomFieldDefinition | null> {
    const id = customFieldIdOfKey(field);
    if (id === null) return null;
    const definitions = await this.registry.definitions({}, tx);
    return definitions.find((definition) => definition.id === id) ?? null;
  }

  private async labelsOf(
    definition: CustomFieldDefinition,
    ids: readonly string[],
    actor: ProjectActor,
    tx: TransactionClient,
  ): Promise<PickOption[]> {
    switch (definition.type) {
      case 'user':
      case 'users':
        return this.userOptions(ids, tx);
      case 'enum':
      case 'multienum':
        return this.itemOptions(definition, ids, tx);
      case 'task':
        return this.taskOptions(ids, actor);
      case 'letter':
        return this.letterOptions(ids, actor);
      case 'node':
        return this.nodeOptions(ids, actor);
      // Остальные типы галочек не дают (публикация такой шаг не пропустит).
      default:
        return [];
    }
  }

  /** Сотрудники значения — действующие: уволенному задачу не назначить. */
  private async userOptions(ids: readonly string[], tx: TransactionClient): Promise<PickOption[]> {
    const active = new Set(await this.users.filterActiveUserIds([...ids], tx));
    const people = active.size > 0 ? await this.users.findRefs([...active], tx) : [];
    const nameById = new Map(people.map((person) => [person.id, person.displayName]));
    return ids.flatMap((id) => {
      const label = nameById.get(id);
      return active.has(id) && label ? [{ value: id, label }] : [];
    });
  }

  /** Варианты справочника: действующие по порядку показа, затем уже
   *  стоящие в записи (архивный вариант остаётся видимым). */
  private async itemOptions(
    definition: CustomFieldDefinition,
    ids: readonly string[],
    tx: TransactionClient,
  ): Promise<PickOption[]> {
    const dictionaryId = definition.settings.dictionaryId;
    if (!dictionaryId) return [];
    const items = await this.dictionaries.itemsOf(dictionaryId, tx);
    const options: PickOption[] = items
      .filter((item) => item.isActive)
      .map((item) => ({ value: item.id, label: item.name }));
    const known = new Set(options.map((option) => option.value));
    const stale = new Map(
      items.filter((item) => !item.isActive).map((item) => [item.id, item.name]),
    );
    for (const id of ids) {
      const label = stale.get(id);
      if (label !== undefined && !known.has(id)) {
        options.push({ value: id, label });
        known.add(id);
      }
    }
    return options;
  }

  private async taskOptions(ids: readonly string[], actor: ProjectActor): Promise<PickOption[]> {
    return this.refOptions(
      ids,
      (list) => this.tasks.visibleForMany(list, actor),
      (list) => this.tasks.refs(list),
    );
  }

  private async letterOptions(ids: readonly string[], actor: ProjectActor): Promise<PickOption[]> {
    return this.refOptions(
      ids,
      (list) => this.letters.visibleForMany(list, actor),
      (list) => this.letters.refs(list),
    );
  }

  private async nodeOptions(ids: readonly string[], actor: ProjectActor): Promise<PickOption[]> {
    return this.refOptions(
      ids,
      (list) => this.nodes.visibleForMany(list, actor),
      (list) => this.nodes.refs(list),
    );
  }

  /** Записи-ссылки значения: только видимые нажавшему и существующие —
   *  порядок значений поля, имя — из порта владельца. */
  private async refOptions(
    ids: readonly string[],
    visibleForMany: (ids: readonly string[]) => Promise<ReadonlySet<string>>,
    refs: (ids: readonly string[]) => Promise<{ id: string; name: string }[]>,
  ): Promise<PickOption[]> {
    if (ids.length === 0) return [];
    const visible = await visibleForMany(ids);
    const shown = ids.filter((id) => visible.has(id));
    if (shown.length === 0) return [];
    const nameById = new Map((await refs(shown)).map((ref) => [ref.id, ref.name]));
    return shown.flatMap((id) => {
      const label = nameById.get(id);
      return label ? [{ value: id, label }] : [];
    });
  }
}
