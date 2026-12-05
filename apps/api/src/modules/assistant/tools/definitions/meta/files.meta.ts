import type { ToolStandard } from '../../tool-definition.js';

/** Стандарт описания инструментов вложений (#926, #1246). */
export const filesMeta = {
  'files.extract_text': {
    why: 'Прочитать текст PDF (в т.ч. OCR сканов), DOCX или фото по fileId.',
    whenToUse:
      '«Прочитай, что в приложенном акте», «прочитай скан письма», «что написано в смете/договоре», «покажи текст файла».',
    whenNotToUse:
      'Не для описи вложений (letters.attachments) и не для поиска фразы в большом 50+ стр. файле (files.search_in_file).',
    subject: 'файл',
    effect: 'read',
    example: {
      input: { fileId: '9c0d1e2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f' },
      note: 'fileId из letters.attachments или из сообщения чата',
    },
    returns:
      'Текст по страницам с отметкой OCR/уверенности; нераспознанные страницы помечены отдельно.',
    nextStep:
      'Ответь со ссылкой на файл и страницу; для объёмного PDF используй files.search_in_file или files.read_pages.',
    intent: 'get',
  },
  'files.search_in_file': {
    why: 'Найти страницы и цитаты внутри большого PDF/скана по словам или шифру.',
    whenToUse:
      '«Найди в этом 50-страничном PDF про гарантию», «где в договоре упоминается шифр 72-18П-ПТ», «поищи в приложении сумму».',
    whenNotToUse:
      'Не для поиска по всему порталу (search.query) и не для короткого файла на 1–3 страницы (files.extract_text).',
    subject: 'файл',
    effect: 'read',
    example: {
      input: { fileId: '9c0d1e2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f', query: 'срок поставки', limit: 5 },
      note: 'Поиск по постраничному индексу конкретного файла',
    },
    returns: 'Список номеров страниц и коротких сниппетов с совпадениями внутри файла.',
    nextStep:
      'Если нужен полный контекст найденных страниц — вызови files.read_pages с нужным диапазоном.',
    intent: 'search',
  },
  'files.read_pages': {
    why: 'Прочитать диапазон страниц (до 20 стр.) PDF или многостраничного скана.',
    whenToUse:
      '«Прочитай страницы 1–2 шапки письма», «покажи страницы 72–74 договора», «открой нужный раздел после files.search_in_file».',
    whenNotToUse:
      'Не для поиска неизвестной страницы вслепую — сначала найди номер страницы через files.search_in_file.',
    subject: 'файл',
    effect: 'read',
    example: {
      input: { fileId: '9c0d1e2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f', fromPage: 1, toPage: 2 },
      note: 'Чтение первых 2 страниц для реквизитов или диапазона по итогам поиска',
    },
    returns:
      'Текст запрошенного диапазона страниц с источником (native/ocr) и предупреждением о низком качестве.',
    nextStep: 'Ответь по содержанию со ссылкой на файл и номера страниц.',
    intent: 'get',
  },
} satisfies Record<string, ToolStandard>;
