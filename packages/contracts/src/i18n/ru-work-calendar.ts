import { plural } from './plural.js';

/** Русские UI-строки настроек календаря и производственного календаря компании (#2061, I15). */
export const workCalendarStrings = {
  /** Кнопка шестерёнки в шапке Календаря. */
  settingsButton: 'Настройки календаря',
  /** Заголовок окна настроек. */
  dialogTitle: 'Настройки календаря',
  dialogSubtitle: 'Общие правила календаря компании — применяются ко всем сотрудникам и формулам',
  dialogSubtitleReadOnly: 'Только просмотр — редактировать может администратор календаря',
  sectionsLabel: 'Разделы',
  sectionWorkCalendar: 'Рабочий календарь',

  /** Шапка правой панели производственного календаря. */
  prevYear: 'Предыдущий год',
  nextYear: 'Следующий год',
  viewList: 'Список',
  viewYearGrid: 'Сетка года',
  recurringLabel: 'Каждый год',
  recurringBadge: 'Ежегодно',
  summaryCounts: (holidays: number, transfers: number): string => {
    const h = `${holidays} ${plural(holidays, ['праздник', 'праздника', 'праздников'])}`;
    const t = `${transfers} ${plural(transfers, ['перенос', 'переноса', 'переносов'])}`;
    return `${h} · ${t}`;
  },

  /** Секция 1: Праздничные и дополнительные выходные. */
  holidaysTitle: 'Праздничные и дополнительные выходные',
  holidaysHint:
    'Отметьте «Каждый год» для постоянных праздников — они автоматически перенесутся на следующие годы',
  addHoliday: 'Добавить выходной',
  holidaysEmpty: 'Праздничных дней на этот год пока нет',
  datePlaceholder: 'Выберите дату',
  holidayNamePlaceholder: 'Название праздника',
  removeRow: 'Удалить строку',

  /** Секция 2: Переносы рабочих дней. */
  transfersTitle: 'Переносы рабочих дней',
  transfersHint: 'Пара «нерабочий будний день ⇄ рабочая суббота» по постановлению о переносах',
  addTransfer: 'Добавить перенос',
  transfersEmpty: 'Переносов рабочих дней на этот год нет',
  transferOffLabel: 'Выходной (будний)',
  transferWorkLabel: 'Рабочий выходной',
  transferCommentPlaceholder: 'Комментарий',

  /** Обзорная сетка 12 месяцев. */
  legendWeekend: 'Выходной (сб, вс)',
  legendHoliday: 'Праздник / перенесённый выходной',
  legendWorkday: 'Рабочая суббота (перенос)',
  gridClickHint: 'Наведите на отмеченный день, чтобы увидеть название праздника или переноса',

  /** Сохранение и валидация. */
  save: 'Сохранить',
  saving: 'Сохранение',
  savedSuccess: (year: number): string => `Производственный календарь на ${year} год сохранён`,
  loadError: 'Не удалось загрузить производственный календарь',
  validationDateRequired: 'Укажите дату во всех добавленных строках',
  validationWrongYear: (year: number): string => `Все даты должны относиться к ${year} году`,
  validationDuplicateDate: (date: string): string => `Дата ${date} указана больше одного раза`,
  validationSameTransferDate: 'В переносе даты выходного и рабочего дня не могут совпадать',
  unsavedHint: 'Есть несохранённые изменения',

  /** Метки дней в Календаре и тултипах. */
  dayOffBadge: 'Выходной',
  workdayTransferBadge: 'Рабочий день',
} as const;
