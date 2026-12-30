/**
 * Русские UI-строки единого текстового редактора и просмотрщика Markdown (ADR-0063, #720).
 * Все термины — деловой русский язык без англицизмов (I15).
 */
export const richTextStrings = {
  /** Кнопка раскрытия/скрытия панели форматирования в композере чата. */
  toggleFormatting: 'Форматирование текста',
  toolbarLabel: 'Панель форматирования',
  bubbleLabel: 'Быстрое форматирование',

  bold: 'Жирный (Ctrl+B)',
  italic: 'Курсив (Ctrl+I)',
  underline: 'Подчёркнутый (Ctrl+U)',
  strike: 'Зачёркнутый',
  inlineCode: 'Код в строке',
  codeBlock: 'Блок кода',
  blockquote: 'Цитата',
  bulletList: 'Маркированный список',
  orderedList: 'Нумерованный список',
  taskList: 'Список задач',
  heading2: 'Заголовок',
  heading3: 'Подзаголовок',
  table: 'Таблица',
  horizontalRule: 'Разделитель',
  link: 'Ссылка',
  linkPrompt: 'Адрес ссылки (https://…)',
  linkApply: 'Применить',
  linkRemove: 'Убрать ссылку',
  linkInvalid: 'Укажите корректный адрес (https:// или ссылка портала)',
  clearFormatting: 'Очистить форматирование',

  /** Палитра цветов текста и маркера (модель Notion, 7 семантических оттенков). */
  colorMenu: 'Цвет текста и выделение',
  textColorHeading: 'Цвет текста',
  highlightHeading: 'Выделение маркером',
  colorDefault: 'По умолчанию',
  highlightNone: 'Без выделения',
  colors: {
    gray: 'Серый',
    red: 'Красный',
    orange: 'Оранжевый',
    yellow: 'Жёлтый',
    green: 'Зелёный',
    blue: 'Синий',
    purple: 'Фиолетовый',
  },

  /** Просмотрщик .md-файлов в модуле вложений. */
  mdViewDocument: 'Документ',
  mdViewSource: 'Исходник',

  /** Действия и окно просмотра широких Markdown-таблиц в чатах и карточках. */
  tableCopy: 'Копировать таблицу',
  tableCopied: 'Скопировано',
  tableExpand: 'Развернуть таблицу',
  tableClose: 'Закрыть просмотр таблицы',
  tableWrapOn: 'Перенос строк',
  tableWrapOff: 'Без переноса',
  tableScrollHint: 'Есть скрытые колонки',
  tableSize: (rows: number, cols: number) => `${rows} × ${cols}`,

  /** Компактная плашка переключения режима после внешней вставки или вставки Markdown (#2042). */
  pasteBarLabel: 'Режим вставки текста',
  pasteExternalListNotice: 'Список вставлен текстом',
  pasteRichNotice: 'Вставлено с форматированием',
  pasteMarkdownNotice: 'Обнаружено форматирование текста',
  pasteKeepAsList: 'Оставить списком',
  pasteAsPlain: 'Только текст',
  pasteApplyMarkdown: 'Применить форматирование',
  pasteDismiss: 'Скрыть подсказку',
} as const;
