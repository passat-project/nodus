import type { GoldenCase } from '../golden-set.types.js';

/** #1277: единый поиск по порталу вместо перебора списков и файлов. */
export const BATCH_1277_CASES: readonly GoldenCase[] = [
  {
    id: 'gip-search-portal-01',
    role: 'gip',
    form: 'colloquial',
    query: 'Где мы обсуждали гарантию по договору на Северный?',
    expectedTools: ['search.query'],
    forbiddenTools: ['tasks.create'],
    rationale:
      'Вопрос «где обсуждали» — единый поиск по чатам, письмам и вложениям; создание задачи не просили.',
  },
  {
    id: 'sec-search-portal-01',
    role: 'secretary',
    form: 'official',
    query: 'Найди письмо про приёмку объекта за ноябрь',
    expectedTools: ['search.query'],
    forbiddenTools: ['letters.transition'],
    rationale:
      'Поиск письма по смыслу и периоду — search.query с фильтром from; регистрация нового письма не нужна.',
  },
  {
    id: 'employee-search-kb-01',
    role: 'employee',
    form: 'colloquial',
    query: 'В каком регламенте написано про сроки приёмки?',
    expectedTools: ['search.query'],
    forbiddenTools: ['files.search_in_file'],
    rationale:
      'Поиск по всем статьям Базы знаний, а не по одному известному PDF — search.query с types=kb_page.',
  },
  {
    id: 'admin-search-portal-01',
    role: 'admin',
    form: 'typo',
    query: 'Поищи упоминание шифра 72-18П-ПТ в переписке',
    expectedTools: ['search.query'],
    forbiddenTools: ['chat.send'],
    rationale:
      'Точный шифр ищется единым поиском по сообщениям и письмам (instant); отправка сообщения не просилась.',
  },
];
