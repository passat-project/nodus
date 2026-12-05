import type { GoldenCase } from '../golden-set.types.js';

/** #1246: локальный OCR и постраничная работа с объёмными PDF-вложениями. */
export const BATCH_1246_CASES: readonly GoldenCase[] = [
  {
    id: 'gip-file-search-01',
    role: 'gip',
    form: 'colloquial',
    query: 'Найди в файле договора, на какой странице указан шифр 72-18П-ПТ',
    expectedTools: ['files.search_in_file'],
    forbiddenTools: ['tasks.create'],
    rationale:
      'Поиск конкретного шифра или фразы внутри объёмного PDF-файла — files.search_in_file; создание письма не просили.',
  },
  {
    id: 'sec-file-pages-01',
    role: 'secretary',
    form: 'official',
    query: 'Прочитай страницы 1–2 шапки письма из приложенного PDF-скана',
    expectedTools: ['files.read_pages'],
    forbiddenTools: ['chat.send'],
    rationale:
      'Чтение конкретного диапазона страниц (шапки стр. 1–2) многостраничного PDF — files.read_pages; регистрация не просилась.',
  },
];
