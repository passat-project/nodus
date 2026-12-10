import type { ToolStandard } from '../../tool-definition.js';

/** Стандарт описания инструмента единого поиска (#1277). */
export const searchMeta = {
  'search.query': {
    why: 'Найти информацию по всему порталу одним запросом: задачи, письма, сообщения, проекты, сотрудники и База знаний.',
    whenToUse:
      '«Где мы обсуждали гарантию по договору?», «найди письмо про приёмку», «в каком регламенте написано про сроки?», «поищи упоминание шифра 72-18П-ПТ», «что есть по проекту Северный?».',
    whenNotToUse:
      'Не для чтения известного файла (files.extract_text) или известной статьи БЗ (kb.get_page), не для списка баз/оглавления БЗ (kb.list_spaces, kb.get_tree) и не для действий.',
    subject: 'информация портала',
    alsoSubjects: ['задача', 'письмо', 'сообщение', 'проект', 'сотрудник', 'статья базы знаний'],
    effect: 'read',
    example: {
      input: {
        query: 'гарантия по договору',
        mode: 'instant',
        types: ['letter', 'kb_page'],
      },
      note: 'при пустом instant инструмент сам повторит умный поиск semantic с теми же фильтрами (в т.ч. spaceIds)',
    },
    returns:
      'Список совпадений: тип, номер/название, сниппет, id, глава статьи БЗ и подсказка следующего шага.',
    nextStep:
      'Для kb_page прочитай статью целиком через kb.get_page и дай кнопку ui.open_entity; для attachment_pdf дочитай страницы через files.read_pages.',
    intent: 'search',
  },
} satisfies Record<string, ToolStandard>;
