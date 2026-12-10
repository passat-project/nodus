import type { GoldenCase } from '../golden-set.types.js';

/** #1209: Agentic RAG по Базе знаний — список баз, оглавление и полное чтение статей/глав. */
export const BATCH_1209_CASES: readonly GoldenCase[] = [
  {
    id: 'employee-kb-spaces-01',
    role: 'employee',
    form: 'official',
    query: 'Покажи список всех доступных баз знаний на портале',
    expectedTools: ['kb.list_spaces'],
    forbiddenTools: ['tasks.create'],
    rationale:
      'Явный запрос списка доступных баз знаний — kb.list_spaces; создание задачи не просили.',
  },
  {
    id: 'gip-kb-tree-01',
    role: 'gip',
    form: 'colloquial',
    query: 'Покажи оглавление руководства по Nodus, какие там разделы и статьи',
    expectedTools: ['kb.get_tree'],
    forbiddenTools: ['projects.structure'],
    rationale:
      'Запрос оглавления и дерева разделов базы знаний — kb.get_tree, а не структура папок проекта.',
  },
  {
    id: 'employee-kb-page-01',
    role: 'employee',
    form: 'official',
    query: 'Прочитай целиком статью базы знаний про учёт времени и правку часов',
    expectedTools: ['kb.get_page'],
    forbiddenTools: ['files.extract_text'],
    rationale: 'Чтение статьи Базы знаний — kb.get_page, а не извлечение текста PDF-вложения.',
  },
  {
    id: 'sec-kb-guide-01',
    role: 'secretary',
    form: 'typo',
    query: 'Найди в руководстве инструкцию про регистрацию писем',
    expectedTools: ['search.query'],
    forbiddenTools: ['letters.transition'],
    rationale:
      'Поиск инструкции в руководстве — search.query по базе знаний, а не изменение статуса письма.',
  },
];
