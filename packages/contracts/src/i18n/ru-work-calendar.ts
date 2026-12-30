import { plural } from './plural.js';

/** Русские UI-строки настроек календаря и производственного календаря компании (#2061, I15). */
export const workCalendarStrings = {
  /** Кнопка шестерёнки в шапке Календаря. */
  settingsButton: 'Настройки календаря',
  /** Заголовок окна настроек. */
  dialogTitle: 'Настройки календаря',
  dialogSubtitleReadOnly: 'Только просмотр',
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
  addHoliday: 'Добавить выходной',
  holidaysEmpty: 'Праздничных дней на этот год пока нет',
  datePlaceholder: 'Выберите дату',
  holidayNamePlaceholder: 'Название праздника',
  removeRow: 'Удалить строку',

  /** Секция 2: Переносы рабочих дней. */
  transfersTitle: 'Переносы рабочих дней',
  addTransfer: 'Добавить перенос',
  transfersEmpty: 'Переносов рабочих дней на этот год нет',
  transferOffLabel: 'Выходной (будний)',
  transferWorkLabel: 'Рабочий выходной',
  transferCommentPlaceholder: 'Комментарий',

  /** Обзорная сетка 12 месяцев. */
  legendWeekend: 'Выходной (сб, вс)',
  legendHoliday: 'Праздник / перенесённый выходной',
  legendWorkday: 'Рабочая суббота (перенос)',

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
  transferDefaultName: 'Перенос рабочего дня',
  workdayTransferLabel: (ddmm: string): string => `Рабочий день (перенос с ${ddmm})`,
  workdayFallbackLabel: 'Рабочий выходной',
  holidayTransferLabel: (ddmm: string): string => `Выходной (перенос на ${ddmm})`,
  holidayFallbackLabel: 'Праздничный день',
  workdayShortTransferLabel: (ddmm: string): string => `Перенос с ${ddmm}`,
  workdayShortFallbackLabel: 'Рабочий',
  holidayShortTransferLabel: (ddmm: string): string => `Перенос на ${ddmm}`,
  holidayShortFallbackLabel: 'Праздник',
} as const;
