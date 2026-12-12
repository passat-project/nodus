import type { AbsenceType } from '../absences/absence-types.js';

/**
 * Русские UI-строки модуля «Отсутствия» (#1097) — часть словаря `ui`
 * (собирается в ru.ts). Подписи причин — три формы: полная (списки, окно),
 * короткая (полоса графика) и фраза статуса («В отпуске» — под именем
 * сотрудника и в подсказках значка).
 */
const plural = (n: number, forms: readonly [string, string, string]): string => {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
};

const days = (n: number): string => `${n} ${plural(n, ['день', 'дня', 'дней'])}`;

const types: Record<AbsenceType, string> = {
  vacation: 'Трудовой отпуск',
  sick: 'Больничный',
  business_trip: 'Командировка',
  unpaid: 'Отпуск за свой счёт',
  parental: 'Декретный отпуск',
  study: 'Учебный отпуск',
  social: 'Социальный отпуск',
  day_off: 'Отгул',
  parental_day: 'День матери и отца',
  duty: 'Гособязанности, сборы, донорский день',
  medical_checkup: 'Диспансеризация',
  absenteeism: 'Прогул',
  other: 'Другое',
};

const typesShort: Record<AbsenceType, string> = {
  vacation: 'Отпуск',
  sick: 'Больничный',
  business_trip: 'Командировка',
  unpaid: 'За свой счёт',
  parental: 'Декрет',
  study: 'Учёба',
  social: 'Соц. отпуск',
  day_off: 'Отгул',
  parental_day: 'День матери / отца',
  duty: 'Гособязанности',
  medical_checkup: 'Диспансеризация',
  absenteeism: 'Прогул',
  other: 'Отсутствие',
};

const phrases: Record<AbsenceType, string> = {
  vacation: 'В отпуске',
  sick: 'На больничном',
  business_trip: 'В командировке',
  unpaid: 'В отпуске за свой счёт',
  parental: 'В декретном отпуске',
  study: 'В учебном отпуске',
  social: 'В социальном отпуске',
  day_off: 'В отгуле',
  parental_day: 'День матери и отца',
  duty: 'Исполняет гособязанности',
  medical_checkup: 'На диспансеризации',
  absenteeism: 'Отсутствует',
  other: 'Отсутствует',
};

/** Будущее отсутствие: «Отпуск с 10 декабря» — именительный падеж причины. */
const upcoming: Record<AbsenceType, string> = {
  vacation: 'Отпуск',
  sick: 'Больничный',
  business_trip: 'Командировка',
  unpaid: 'Отпуск за свой счёт',
  parental: 'Декретный отпуск',
  study: 'Учебный отпуск',
  social: 'Социальный отпуск',
  day_off: 'Отгул',
  parental_day: 'День матери и отца',
  duty: 'Гособязанности',
  medical_checkup: 'Диспансеризация',
  absenteeism: 'Отсутствие',
  other: 'Отсутствие',
};

export const absencesStrings = {
  tab: 'Отсутствия',
  title: 'Отсутствия',
  types,
  typesShort,
  phrases,
  upcoming,
  // Строка статуса. Окончание — включительно, поэтому «по», а не «до»:
  // «В отпуске по 24 декабря», «В отпуске с 10 по 24 декабря».
  until: (phrase: string, to: string): string => `${phrase} по ${to}`,
  range: (phrase: string, from: string, to: string): string => `${phrase} с ${from} по ${to}`,
  since: (phrase: string, from: string): string => `${phrase} с ${from}`,
  onDay: (phrase: string, day: string): string => `${phrase} ${day}`,
  todayOnly: (phrase: string): string => `${phrase} сегодня`,
  openEnded: 'дата выхода не указана',
  // Период без слов: открытый конец — «с 8 декабря».
  periodFrom: (day: string): string => `с ${day}`,
  // Срок отсутствия без слов — рядом со значком причины («по 2 дек»).
  compactSince: (day: string): string => `с ${day}`,
  compactUntil: (day: string): string => `по ${day}`,
  compactToday: 'сегодня',
  substitute: (name: string): string => `Замещает: ${name}`,
  // Шапка графика
  scaleLabel: 'Масштаб графика',
  scaleDay: 'День',
  scaleWeek: 'Неделя',
  scaleMonth: 'Месяц',
  scaleYear: 'Год',
  today: 'Сегодня',
  prevPeriod: 'Предыдущий период',
  /** Подпись периода открывает календарь выбора любой даты. */
  pickPeriod: 'Перейти к дате',
  nextPeriod: 'Следующий период',
  prevYear: 'Предыдущий год',
  nextYear: 'Следующий год',
  /** Подпись дня и недели в листалке периода. */
  weekRange: (from: string, to: string): string => `${from} – ${to}`,
  noDepartment: 'Без подразделения',
  /** Кнопка выбора подразделения в шапке (как «Портфели» в проектах). */
  departmentMenu: 'Подразделение',
  allDepartments: 'Все подразделения',
  // Фильтры строки инструментов (панель фильтра списка)
  filterPresence: 'В периоде',
  presenceHas: 'Есть отсутствия',
  presenceNone: 'Нет отсутствий',
  presenceNoVacation: 'Нет отпуска',
  presetAbsent: 'С отсутствиями',
  presetVacations: 'Отпуска',
  presetSick: 'Больничные',
  presetTrips: 'Командировки',
  presetNoVacation: 'Без отпуска в периоде',
  vacationPlan: 'График отпусков',
  vacationPlanHint: 'Годовой план трудовых отпусков: запланированные и оформленные',
  vacationDays: (planned: number, used: number): string => `${used}/${planned}`,
  vacationDaysHint: (planned: number, used: number): string =>
    `Отпуск за год: всего ${days(planned)}, из них оформлено ${days(used)}`,
  gridLabel: 'График отсутствий',
  legend: 'Причины отсутствий',
  empty: 'Сотрудники не найдены',
  resetFilters: 'Сбросить фильтры',
  loadError: 'Не удалось загрузить график отсутствий',
  hintCreate: 'Проведите по строке сотрудника, чтобы добавить отсутствие',
  barLabel: (name: string, type: string, period: string): string => `${name}: ${type}, ${period}`,
  planned: 'По графику',
  confirmed: 'Оформлен',
  // Окно отсутствия
  dialogNew: 'Новое отсутствие',
  dialogEdit: 'Отсутствие',
  fieldEmployee: 'Сотрудник',
  fieldType: 'Причина',
  fieldFrom: 'Начало',
  fieldTo: 'Окончание',
  fieldStatus: 'Статус',
  fieldSubstitute: 'Замещает',
  fieldComment: 'Комментарий',
  commentPlaceholder: 'Видят только сотрудник, его руководитель и отдел кадров',
  noEndDate: 'Дата окончания неизвестна',
  pickEmployee: 'Выберите сотрудника',
  noSubstitute: 'Не назначен',
  periodSummary: (count: number): string => days(count),
  delete: 'Удалить',
  // История изменений
  fieldPeriod: 'Период',
  historyTitle: 'История изменений',
  historySubtitle: 'Кто и когда добавлял, менял и удалял отсутствия',
  historyOpen: 'История изменений',
  historyAllEmployees: 'Все сотрудники',
  historyEmpty: 'За выбранный период изменений нет',
  historyEmptyHint: 'Измените период или сотрудника в фильтрах',
  historyLoading: 'Загружаем историю…',
  historyError: 'Не удалось загрузить историю',
  historyActionAll: 'Все',
  historyActionCreate: 'Создание',
  historyActionUpdate: 'Правка',
  historyActionDelete: 'Удаление',
  historyDone: {
    create: 'Создано',
    update: 'Изменено',
    delete: 'Удалено',
  },
  historyWho: 'Кто',
  /** Подпись автора под действием: «Изменил(а) · Анна Ночная». */
  historyBy: {
    create: 'Создал(а)',
    update: 'Изменил(а)',
    delete: 'Удалил(а)',
  },
  historySystem: 'Система',
  historyCount: (count: number): string => `Записей: ${count}`,
  historyLimit: 'Показаны последние 300 записей',
  historyCommentChanged: 'Изменён комментарий',
  historySubstituteChanged: 'Изменён заместитель',
  historyFilterAction: 'Действие',
  // Подтверждение правки периода (перенос/растяжение полосы)
  changeTitle: 'Изменить отсутствие?',
  changeEmployee: (name: string): string => `${name} — изменится период записи`,
  changeFrom: 'Было',
  changeTo: 'Станет',
  changeConfirm: 'Изменить',
  changeHint: 'Изменение увидят все: запись в графике и в карточке сотрудника обновится.',
  changeTimeCleared:
    'Время частичного дня сбросится — на несколько дней отсутствие идёт целыми днями.',
  deleteTitle: 'Удалить отсутствие?',
  deleteText: (name: string, type: string, period: string): string =>
    `${name}: ${type}, ${period}. Запись исчезнет из графика у всех сотрудников.`,
  readOnlyHint: 'Изменять эту запись могут руководитель сотрудника и отдел кадров',
  readOnlyHintRestricted: 'Изменять эту запись может только отдел кадров',
  historyAllAccessible: 'Все доступные',
  historyPeriodTooWide: 'Выберите период не длиннее 400 дней',
  periodWithTime: (period: string, from: string, to: string): string => `${period}, ${from}–${to}`,
  createdBy: (name: string): string => `Добавил: ${name}`,
  // Больничный поверх отпуска (ст. 171 ТК РБ)
  overlapTitle: 'Больничный приходится на отпуск',
  overlapText: (period: string, count: number): string =>
    `Отпуск ${period} пересекается с больничным на ${days(count)}. Что сделать с отпуском?`,
  overlapExtend: 'Продлить отпуск',
  overlapExtendHint: (count: number): string => `Отпуск станет длиннее на ${days(count)}`,
  overlapExtendNeedsEnd: 'Укажите дату окончания больничного, чтобы продлить отпуск',
  overlapCut: 'Перенести остаток',
  overlapCutHint: 'Отпуск закончится накануне больничного, остаток вносится отдельно',
  overlapKeep: 'Оставить как есть',
  overlapKeepHint: 'Отпуск и больничный останутся в графике оба',
  /** Отпуск внесён кадрами — сдвинуть его вправе только они. */
  overlapHrOnly: 'Отпуск оформил отдел кадров — продление или перенос сделают кадры',
  /** Кроме первого отпуска под больничным задеты ещё: они изменятся так же. */
  overlapOthers: (count: number): string =>
    `Задеты ещё ${count} ${plural(count, ['отпуск', 'отпуска', 'отпусков'])} — изменятся так же`,
  // Отказы формы
  errorEndBeforeStart: 'Окончание раньше начала',
  errorTooLong: 'Слишком длинный период',
  errorOpenEnd: 'Для этой причины нужна дата окончания',
  errorStatus: 'По графику можно внести только трудовой отпуск с датой окончания',
  errorSubstituteSame: 'Заместитель не может совпадать с сотрудником',
  // Время частичного дня
  fieldTime: 'Время',
  timeAllDay: 'Весь день',
  hoursLabel: 'часы',
  minutesLabel: 'минуты',
  timeFrom: 'С',
  timeTo: 'По',
  errorTimePair: 'Укажите и начало, и конец времени — или оставьте весь день',
  errorTimeRange: 'Конец времени должен быть позже начала',
  errorTimeMultiDay: 'Время задаётся только для отсутствия в один день',
  // Результаты действий
  toastCreated: 'Отсутствие добавлено',
  toastAdjusted: (count: number): string =>
    count === 1 ? 'Отпуск изменён вместе с больничным' : 'Отпуска изменены вместе с больничным',
} as const;
