import { KB_SYSTEM_GUIDE_SPACE_ID } from '@nodus/contracts';

import type { ToolStandard } from '../../tool-definition.js';

/** Стандарт описания инструментов модуля «База знаний» (Agentic RAG, #1209). */
export const kbMeta = {
  'kb.list_spaces': {
    why: 'Получить список доступных сотруднику баз знаний, включая системное «Руководство по Nodus».',
    whenToUse:
      '«Какие базы знаний у нас есть?», «где находится руководство по Nodus?», «найди базу знаний проекта» — перед поиском или обзором оглавления конкретной базы.',
    whenNotToUse:
      'Не для поиска текста внутри статей (используй search.query с types: ["kb_page"] и spaceIds) и не для чтения конкретной статьи (kb.get_page).',
    subject: 'база знаний',
    alsoSubjects: ['руководство', 'справка', 'регламент'],
    effect: 'read',
    example: {
      input: { kind: 'corporate' },
      note: 'список корпоративных баз знаний, включая системное руководство по Nodus',
    },
    returns:
      'Список баз: id, название, вид (корпоративная/проектная), пометка системного руководства, число статей и описание.',
    nextStep:
      'Выбери нужный spaceId и вызови kb.get_tree для оглавления либо search.query с spaceIds: [spaceId] для точного поиска внутри одной базы.',
    intent: 'list',
  },
  'kb.get_tree': {
    why: 'Показать оглавление (дерево папок и статей) одной базы знаний.',
    whenToUse:
      '«Что есть в руководстве по Nodus?», «покажи разделы и статьи базы знаний», «с чего начать работу в Nodus» — когда нужен обзор тем и id статей базы.',
    whenNotToUse:
      'Не для полнотекстового поиска по словам/смыслу (используй search.query с spaceIds) и не для чтения текста статьи (kb.get_page).',
    subject: 'оглавление',
    alsoSubjects: ['база знаний', 'руководство', 'статья базы знаний'],
    effect: 'read',
    example: {
      input: { spaceId: KB_SYSTEM_GUIDE_SPACE_ID },
      note: 'дерево папок и статей «Руководства по Nodus»',
    },
    returns: 'Иерархия опубликованных папок и статей базы с их pageId и отметками закрепления.',
    nextStep: 'Выбери подходящую статью из дерева и прочитай её целиком через kb.get_page.',
    intent: 'structure',
  },
  'kb.get_page': {
    why: 'Прочитать статью базы знаний целиком или конкретную её главу по pageId.',
    whenToUse:
      'Нужно прочитать полную инструкцию, пошаговый гайд, регламент или конкретную главу статьи БЗ, найденной через search.query или kb.get_tree.',
    whenNotToUse:
      'Не для поиска неизвестной статьи по словам (сначала search.query или kb.get_tree) и не для чтения PDF/DOCX вложений (files.extract_text).',
    subject: 'статья базы знаний',
    alsoSubjects: ['руководство', 'инструкция', 'регламент', 'глава'],
    effect: 'read',
    example: {
      input: {
        pageId: '00000000-0000-4000-8000-00000000b102',
      },
      note: 'прочитать статью целиком; для длинной статьи можно передать section (slug или заголовок главы)',
    },
    returns:
      'Шапка статьи, путь, список глав с #slug, полный Markdown-текст статьи или выбранной главы и подсказка ссылки ui.open_entity.',
    nextStep:
      'Ответь сотруднику на основе прочитанного текста и приложи кнопку перехода через ui.open_entity kind="kb_page".',
    intent: 'get',
  },
} satisfies Record<string, ToolStandard>;
