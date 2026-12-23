import type { CustomFieldDefinition, CustomFieldModule } from '@nodus/contracts';
import { SystemDictionary } from '@nodus/contracts';

import { dictionaryByCode, workKindIds } from './dictionaries.js';
import { fieldIds } from './field-ids.js';
import { definition, dictionaryRef, moneySettings } from './custom-field-demo-factory.js';
import { counterDemoFields } from './counter-demo-fields.js';
import { formulaDemoFields } from './formula-demo-fields.js';
import { departmentIds } from './org-ids.js';
import { processTypeIds } from './process-type-ids.js';
import { demoProjectTypeIds } from './projects.js';
import { nodeKindIds } from './project-nodes.js';
import { demoVehicleTypeId, tripFields } from './calendar.js';
export { demoTaskCustomFields } from './custom-fields-task-values.js';

/** Демо-реестр атрибутов портала (#631): одно определение — много мест.
 *  Посев повторяет миграцию: системные «Шифр»/«Заказчик»/«Код» (детермини-
 *  рованные id), сквозная «Марка» (вид папки + тип задачи), глобальная
 *  переменная, ссылки на записи. Определения живут массивом: мок-хендлеры
 *  создают, правят и удаляют их как сервер.
 *
 *  I5 (>300 строк): файл — ДАННЫЕ посева (определения реестра и значения
 *  демо-задач), не god-object: одна ответственность «демо-мир атрибутов»,
 *  логика живёт в хендлерах и `custom-fields-rules.ts`. Разделять определения
 *  и значения по файлам нет смысла — они правятся вместе при смене посева. */

/** Привязка к типам (#432, В2): стандарт и переработка — основные
 *  демо-типы задач; «Сайт заказчика» и «Проект-источник» намеренно без
 *  мест — проверка правила «атрибут без привязок нигде не показывается». */
const STD = [processTypeIds.standard];
const STD_OVT = [processTypeIds.standard, processTypeIds.overtime];

/** Все демо-типы проектов и виды папок (посев миграции #631, Р9).
 *  Архивный «Госзакупки» тоже: миграция привязывает системные поля ко всем
 *  строкам project_types без фильтра архива (#646). */
const ALL_PROJECT_TYPES = [
  demoProjectTypeIds.contract,
  demoProjectTypeIds.topic,
  demoProjectTypeIds.procurement,
];
const ALL_NODE_KINDS = [nodeKindIds.section, nodeKindIds.komplekt];

/** Определения в порядке реестра (sortOrder назначает файл-фабрика ниже). */
export const demoCustomFieldDefinitions: CustomFieldDefinition[] = [
  definition(
    fieldIds.projectCode,
    'text',
    'Шифр',
    { projectTypeIds: ALL_PROJECT_TYPES },
    {
      hint: 'Шифр договора, например 22-01',
    },
  ),
  definition(fieldIds.projectClient, 'counterparty', 'Заказчик', {
    projectTypeIds: ALL_PROJECT_TYPES,
  }),
  definition(
    fieldIds.nodeCode,
    'text',
    'Код',
    { nodeKindIds: ALL_NODE_KINDS },
    {
      hint: 'Код папки в структуре проекта',
    },
  ),
  definition(
    fieldIds.invoiceNumber,
    'text',
    '№ накладной',
    { processTypeIds: STD },
    {
      hint: 'Номер из накладной поставщика',
    },
  ),
  definition(fieldIds.handoverDate, 'date', 'Дата передачи', { processTypeIds: STD }),
  definition(fieldIds.customer, 'user', 'Сотрудник-заказчик', { processTypeIds: STD }),
  definition(
    fieldIds.contractAmount,
    'money',
    'Сумма договора',
    { processTypeIds: STD },
    {
      settings: moneySettings,
      dictionary: dictionaryRef(SystemDictionary.CURRENCY),
    },
  ),
  definition(
    fieldIds.workKind,
    'enum',
    'Вид работ',
    { processTypeIds: STD },
    {
      settings: { dictionaryId: dictionaryByCode('work-kind')!.id },
      dictionary: dictionaryRef('work-kind'),
      defaultValue: { kind: 'static', value: workKindIds.design },
    },
  ),
  definition(
    fieldIds.objects,
    'enum',
    'Объекты',
    { processTypeIds: STD },
    {
      settings: { dictionaryId: dictionaryByCode('object')!.id, multiple: true },
      dictionary: dictionaryRef('object'),
    },
  ),
  definition(fieldIds.overtime, 'duration', 'Часы переработки', {
    processTypeIds: STD_OVT,
  }),
  definition(fieldIds.overtimeDate, 'date', 'Дата переработки', {
    processTypeIds: [processTypeIds.overtime],
  }),
  definition(fieldIds.approved, 'bool', 'Согласовано с заказчиком', { processTypeIds: STD }),
  definition(
    fieldIds.projectFolder,
    'link',
    'Папка проекта',
    { processTypeIds: STD },
    {
      hint: 'Путь в общем хранилище',
    },
  ),
  definition(fieldIds.customerSite, 'link', 'Сайт заказчика', {}),
  definition(
    fieldIds.applicantDepartment,
    'department',
    'Подразделение заявителя',
    { processTypeIds: STD },
    { defaultValue: { kind: 'author_department' } },
  ),
  definition(
    fieldIds.area,
    'number',
    'Площадь, м²',
    { processTypeIds: STD },
    {
      settings: { precision: 2 },
    },
  ),
  definition(fieldIds.customerComment, 'long_text', 'Комментарий заказчика', {
    processTypeIds: STD,
  }),
  definition(
    fieldIds.customerObservers,
    'user',
    'Наблюдатели заказчика',
    { processTypeIds: STD },
    { settings: { multiple: true } },
  ),
  definition(fieldIds.sourceProject, 'project', 'Проект-источник', {}),
  definition(fieldIds.contractor, 'counterparty', 'Подрядчик', { processTypeIds: STD }),
  // Бывший «скрытый»: глобального скрытия нет (О2) — атрибут без привязок,
  // значения живы, процессы читают; «спрятать» = снять привязки.
  definition(
    fieldIds.legacyCode,
    'text',
    'Шифр сметы (служебный)',
    {},
    {
      hint: 'Заполняет автоматика из сметной программы',
    },
  ),
  definition(
    fieldIds.letterObjectCode,
    'text',
    'Шифр объекта',
    { processTypeIds: [processTypeIds.letterIncoming] },
    { hint: 'Шифр проекта или объекта из письма корреспондента' },
  ),
  definition(fieldIds.letterReplyRequired, 'bool', 'Требуется ответ', {
    processTypeIds: [processTypeIds.letterIncoming],
  }),
  definition(fieldIds.letterTask, 'task', 'Задача по письму', {
    processTypeIds: [processTypeIds.letterIncoming],
  }),
  definition(fieldIds.counterpartyErp, 'text', 'Код 1С', {}),
  // Глобальная переменная (Р7): значение одно на компанию, правит админ.
  definition(
    fieldIds.mobilizationDays,
    'number',
    'Срок мобилизации, дней',
    {},
    {
      isCompany: true,
      companyValue: 14,
      hint: 'Глобальная переменная для процессов',
    },
  ),
  // Сквозная «Марка» (критерий приёмки 1): один атрибут — вид папки
  // «Комплект» и тип «Стандартный»; фильтры каждой сущности свои.
  definition(
    fieldIds.marka,
    'enum',
    'Марка',
    {
      processTypeIds: [...STD, processTypeIds.komplekt],
      nodeKindIds: [nodeKindIds.komplekt],
    },
    {
      hint: 'Марка комплекта по СТБ 2255',
      settings: { dictionaryId: dictionaryByCode('set-mark')!.id },
      dictionary: dictionaryRef('set-mark'),
    },
  ),
  ...formulaDemoFields,
  // Счётчики (#630, модель v3) — на своём месте в sequence номеров.
  ...counterDemoFields(),
  ...tripFields.map((item) =>
    definition(
      item.id,
      item.type,
      item.name,
      {
        resourceTypeIds: [demoVehicleTypeId],
      },
      'multiple' in item && item.multiple ? { settings: { multiple: true } } : undefined,
    ),
  ),
  // Атрибуты сотрудников (#814): «Карточка сотрудника» — место использования
  // в bindings; значения — в карточках demoUserCards (юридическая
  // должность/подразделение по трудовой).
  definition(
    fieldIds.employeeLegalPosition,
    'text',
    'Юридическая должность',
    { employeeCard: true },
    { hint: 'Должность по трудовой книжке' },
  ),
  definition(
    fieldIds.employeeLegalDepartment,
    'text',
    'Юридическое подразделение',
    { employeeCard: true },
    { hint: 'Подразделение по трудовой книжке' },
  ),
  // Главные целевые атрибуты #1748 + #1749 добавляются в конец реестра,
  // чтобы не сдвигать внутренние номера `1..27` демо-формул (#632).
  definition(
    fieldIds.activeProjects,
    'project',
    'Активные проекты',
    { processTypeIds: STD_OVT },
    {
      hint: 'Проекты компании, по которым выполняется работа или переработка',
      settings: {
        multiple: true,
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [
            {
              kind: 'rule',
              field: 'type',
              op: 'in',
              value: [demoProjectTypeIds.contract, demoProjectTypeIds.topic],
            },
            {
              kind: 'rule',
              field: 'archived',
              op: 'eq',
              value: false,
            },
          ],
        },
      },
    },
  ),
  definition(
    fieldIds.involvedDepartments,
    'department',
    'Задействованные отделы',
    { processTypeIds: STD },
    {
      hint: 'Несколько подразделений, участвующих в задаче',
      settings: { multiple: true },
    },
  ),
];

// Глобальный порядок реестра (sortOrder): по порядку массива.
demoCustomFieldDefinitions.forEach((entry, index) => {
  entry.sortOrder = index;
});

export function demoFieldById(id: string): CustomFieldDefinition | undefined {
  return demoCustomFieldDefinitions.find((entry) => entry.id === id);
}

/** Следующий внутренний номер (мок «сервер»): sequence не откатывается. */
export { nextFieldNumber } from './field-sequence.js';

/** Атрибуты модуля «Где используется» (семантика GET ?module=). */
export function demoFieldsOfModule(
  module: CustomFieldModule,
  typeCategories: { taskTypeIds: ReadonlySet<string>; letterTypeIds: ReadonlySet<string> },
): CustomFieldDefinition[] {
  return demoCustomFieldDefinitions
    .filter((entry) => {
      if (module === 'company') return entry.isCompany;
      if (module === 'employee') return entry.bindings.employeeCard;
      const { processTypeIds, projectTypeIds, nodeKindIds } = entry.bindings;
      switch (module) {
        case 'task':
          return processTypeIds.some((id) => typeCategories.taskTypeIds.has(id));
        case 'letter':
          return processTypeIds.some((id) => typeCategories.letterTypeIds.has(id));
        case 'project':
          return projectTypeIds.length > 0;
        case 'node':
          return nodeKindIds.length > 0;
      }
    })
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
}

/** Подразделение автора — снимок для умолчания (Р5): текущий пользователь
 *  демо-мира сидит в BIM-отделе. */
export function demoAuthorDepartment(): string {
  return departmentIds.bim;
}

export { fieldIds } from './field-ids.js';
