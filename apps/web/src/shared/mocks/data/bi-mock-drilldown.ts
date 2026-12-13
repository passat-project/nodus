import type {
  BiBuilderFieldMeta,
  BiBuilderSchemaResponse,
  DrilldownQueryBody,
  DrilldownResponse,
} from '@nodus/contracts';

/** Вспомогательный конструктор метаданных поля схемы BI-конструктора. */
function makeField(
  key: string,
  label: string,
  valueKind: BiBuilderFieldMeta['valueKind'],
  aggregatable = false,
  group: BiBuilderFieldMeta['group'] = 'system',
): BiBuilderFieldMeta {
  return {
    key,
    label,
    valueKind,
    groupable: !aggregatable,
    aggregatable,
    filterable: true,
    group,
  };
}

/** Схема 12 сущностей, атрибутов `cf.*`, показателей `ind.*` и реестров для No-Code конструктора. */
export function buildMockBuilderSchema(): BiBuilderSchemaResponse {
  return {
    entities: [
      {
        entity: 'tasks',
        label: 'Задачи',
        available: true,
        fields: [
          makeField('status', 'Статус', 'enum'),
          makeField('priority', 'Приоритет', 'enum'),
          makeField('departmentId', 'Отдел', 'department'),
          makeField('assigneeId', 'Исполнитель', 'user'),
          makeField('projectId', 'Проект', 'project'),
          makeField('createdAt', 'Дата создания', 'date'),
          makeField('planHours', 'План (часы)', 'duration', true),
          makeField('spentHours', 'Факт (часы)', 'duration', true),
          makeField(
            'cf.00000000-0000-4000-8000-00000000cf01',
            'Раздел ПД',
            'enum',
            false,
            'custom_field',
          ),
        ],
      },
      {
        entity: 'time_entries',
        label: 'Трудозатраты',
        available: true,
        fields: [
          makeField('workDate', 'Дата списания', 'date'),
          makeField('userId', 'Сотрудник', 'user'),
          makeField('departmentId', 'Отдел', 'department'),
          makeField('projectId', 'Проект', 'project'),
          makeField('hours', 'Списано часов', 'duration', true),
          makeField('isOvertime', 'Переработка', 'boolean'),
        ],
      },
      {
        entity: 'projects',
        label: 'Проекты',
        available: true,
        fields: [
          makeField('projectStatus', 'Статус проекта', 'enum'),
          makeField('portfolioId', 'Портфель', 'folder'),
          makeField('projectTypeId', 'Тип проекта', 'type'),
          makeField(
            'cf.00000000-0000-4000-8000-00000000cf02',
            'Сумма договора (BYN)',
            'money',
            true,
            'custom_field',
          ),
        ],
      },
      {
        entity: 'folders',
        label: 'Папки и комплекты',
        available: true,
        fields: [
          makeField('nodeType', 'Уровень структуры', 'type'),
          makeField('status', 'Статус комплекта', 'enum'),
          makeField(
            'ind.00000000-0000-4000-8000-00000000in01',
            'Готовность комплекта (%)',
            'number',
            true,
            'indicator',
          ),
          makeField('ancestor.stage', 'Этап проекта', 'text', false, 'ancestor'),
        ],
      },
      {
        entity: 'registry_rows',
        label: 'Строки реестра',
        available: true,
        fields: [
          makeField('createdAt', 'Дата записи', 'date'),
          makeField('status', 'Статус', 'enum'),
        ],
      },
      {
        entity: 'letters',
        label: 'Корреспонденция',
        available: true,
        fields: [
          makeField('direction', 'Направление', 'enum'),
          makeField('stageId', 'Этап согласования', 'stage'),
          makeField('registeredAt', 'Дата регистрации', 'date'),
        ],
      },
      {
        entity: 'transitions',
        label: 'Переходы и SLA',
        available: true,
        fields: [
          makeField('stageName', 'Этап', 'stage'),
          makeField('durationHours', 'Время в этапе (ч)', 'duration', true),
          makeField('isReturn', 'Возврат на доработку', 'boolean'),
        ],
      },
      {
        entity: 'users',
        label: 'Сотрудники',
        available: true,
        fields: [
          makeField('departmentId', 'Отдел', 'department'),
          makeField('isRemote', 'Удалённая работа', 'boolean'),
        ],
      },
      {
        entity: 'absences',
        label: 'Отсутствия',
        available: true,
        fields: [
          makeField('absenceType', 'Тип отсутствия', 'enum'),
          makeField('days', 'Дней', 'number', true),
        ],
      },
      {
        entity: 'counterparties',
        label: 'Контрагенты (CRM)',
        available: true,
        fields: [makeField('category', 'Категория', 'enum')],
      },
      {
        entity: 'files',
        label: 'Файлы и хранилище',
        available: true,
        fields: [
          makeField('mimeGroup', 'Тип файла', 'enum'),
          makeField('sizeMb', 'Объём (МБ)', 'number', true),
        ],
      },
      {
        entity: 'kb_pages',
        label: 'База знаний',
        available: true,
        fields: [makeField('status', 'Статус статьи', 'enum')],
      },
    ],
    registries: [
      {
        id: '00000000-0000-4000-8000-00000000rg01',
        name: 'Реестр замечаний экспертизы',
        fields: [
          makeField(
            'cf.00000000-0000-4000-8000-00000000rf01',
            'Раздел',
            'enum',
            false,
            'custom_field',
          ),
          makeField(
            'cf.00000000-0000-4000-8000-00000000rf02',
            'Статус устранения',
            'enum',
            false,
            'custom_field',
          ),
        ],
      },
      {
        id: '00000000-0000-4000-8000-00000000rg02',
        name: 'Реестр выданных актов',
        fields: [
          makeField(
            'cf.00000000-0000-4000-8000-00000000rf03',
            'Этап',
            'enum',
            false,
            'custom_field',
          ),
          makeField(
            'cf.00000000-0000-4000-8000-00000000rf04',
            'Сумма (BYN)',
            'money',
            true,
            'custom_field',
          ),
        ],
      },
    ],
  };
}

/** Генерирует список записей для Drill-down панели «Показать записи». */
export function buildMockDrilldown(body: DrilldownQueryBody): DrilldownResponse {
  const bucketSuffix = body.bucketKey ? ` (${body.bucketKey})` : '';
  const items: DrilldownResponse['items'] = [
    {
      id: '00000000-0000-4000-8000-00000000d001',
      entityKind: 'task',
      title: 'Выпуск рабочей документации КЖ-2.1',
      subtitle: 'ЖК «Северный берег» · М. Климович',
      badge: 'В работе',
      meta: 'План 24 ч · Факт 18.5 ч',
      route: '/tasks',
    },
    {
      id: '00000000-0000-4000-8000-00000000d002',
      entityKind: 'task',
      title: 'Снятие замечаний Госстройэкспертизы (ОВ)',
      subtitle: 'Бизнес-центр на пр. Победителей · А. Клевантович',
      badge: 'Срочно',
      meta: 'Срок: 14.12.2026',
      route: '/tasks',
    },
    {
      id: '00000000-0000-4000-8000-00000000d003',
      entityKind: 'letter',
      title: 'Вх. № 412/26 — Технические условия на водоснабжение',
      subtitle: 'УКС Мингорисполкома',
      badge: 'На резолюции',
      meta: 'Рег. 10.12.2026',
      route: '/correspondence',
    },
    {
      id: '00000000-0000-4000-8000-00000000d004',
      entityKind: 'project',
      title: 'Школа на 1020 мест, мкр. Лошица',
      subtitle: 'Портфель: Общественные здания',
      badge: 'Активный',
      meta: 'Готовность 78%',
      route: '/projects',
    },
    {
      id: '00000000-0000-4000-8000-00000000d005',
      entityKind: 'task',
      title: 'Расчёт инсоляции и КЕО корпус 4',
      subtitle: 'ЖК «Северный берег» · С. Маторин',
      badge: 'Выполнена',
      meta: 'Факт 12 ч',
      route: '/tasks',
    },
  ];
  return {
    title: `Записи показателя${bucketSuffix}`,
    total: 8,
    items: items.slice(0, body.limit),
  };
}
