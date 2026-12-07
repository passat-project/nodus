import type { ToolStandard } from '../../tool-definition.js';

/** Стандарт описания инструмента единого поиска (#1277). */
export const searchMeta = {
  'search.query': {
    why: 'Найти информацию по всему порталу одним запросом: задачи, письма, сообщения, проекты, сотрудники и База знаний.',
    whenToUse:
      '«Где мы обсуждали гарантию по договору?», «найди письмо про приёмку», «в каком регламенте написано про сроки?», «поищи упоминание шифра 72-18П-ПТ», «что есть по проекту Северный?».',
    whenNotToUse:
      'Не для чтения известного файла (files.extract_text/search_in_file), не для списка с точными фильтрами (tasks.list, letters.list, projects.list) и не для действий.',
    subject: 'информация портала',
    alsoSubjects: ['задача', 'письмо', 'сообщение', 'проект', 'сотрудник', 'статья базы знаний'],
    effect: 'read',
    example: {
      input: {
        query: 'гарантия по договору',
        mode: 'instant',
        types: ['letter', 'kb_page'],
      },
      note: 'точные термины — instant; если пусто или запрос своими словами — semantic',
    },
    returns:
      'Список совпадений: тип, номер/название, сниппет, id и ссылка ui.open_entity; для вложений — файл и страница.',
    nextStep:
      'Открой найденное через ui.open_entity. Для attachment_pdf возьми fileId вложения в letters.attachments (письмо) или chat.messages (сообщение) и дочитай страницы через files.read_pages.',
    intent: 'search',
  },
} satisfies Record<string, ToolStandard>;
