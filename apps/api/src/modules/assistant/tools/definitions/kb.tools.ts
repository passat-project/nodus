import {
  KB_SYSTEM_GUIDE_SPACE_ID,
  kbSpaceKindSchema,
  splitMarkdownIntoSections,
  type KbMarkdownSection,
  type KbPageDetail,
  type KbSpaceListResponse,
  type KbTreeItem,
  type KbTreeResponse,
} from '@nodus/contracts';
import { z } from 'zod';

import { asTyped, clip } from '../projections.js';
import { defineTool } from '../tool-definition.js';
import { kbMeta } from './meta/kb.meta.js';

/**
 * Инструменты Agentic RAG по модулю «База знаний» (#1209):
 * навигация по базам (`kb.list_spaces`), оглавление (`kb.get_tree`) и полное чтение
 * статьи или конкретной главы (`kb.get_page`). Все вызовы идут через API от имени
 * сотрудника с сохранением прав доступа, черновики/архив не раскрываются.
 */

/** Предел узлов дерева в одном ответе, чтобы огромная БЗ не переполняла контекст. */
const MAX_TREE_NODES = 120;
/** Предел текста статьи/главы в проекции (оставляет запас под шапку и оглавление в 16k). */
const MAX_PAGE_MARKDOWN_CHARS = 13_500;

/** Приводит метаданные (название/путь) в одну строку для защиты от инъекций разметки. */
function cleanLine(value: string | null | undefined, max = 160): string {
  return clip((value ?? '').replace(/\s+/g, ' ').trim(), max);
}

const listSpacesInput = z
  .object({
    kind: kbSpaceKindSchema.optional(),
  })
  .strict();

export const kbListSpacesTool = defineTool({
  ...kbMeta['kb.list_spaces'],
  id: 'kb.list_spaces',
  title: 'Базы знаний: список',
  description:
    'Возвращает список доступных сотруднику баз знаний (корпоративных и проектных) с их spaceId, числом статей и пометкой системного «Руководства по Nodus». Используй, чтобы выбрать одну конкретную базу для поиска или просмотра дерева.',
  keywords: [
    'базы знаний',
    'список баз',
    'руководство по nodus',
    'справка',
    'регламенты',
    'kb spaces',
  ],
  module: 'kb',
  kind: 'read',
  featureFlag: 'kb',
  hot: true,
  input: listSpacesInput,
  api: { method: 'GET', path: '/kb/spaces' },
  build: (input) => ({
    path: '/kb/spaces',
    query: input.kind ? { kind: input.kind } : undefined,
  }),
  project: (data: KbSpaceListResponse) => {
    const payload = asTyped<KbSpaceListResponse>(data);
    const items = Array.isArray(payload?.items) ? payload.items : [];
    if (items.length === 0) {
      return { text: 'Доступных баз знаний не найдено.' };
    }
    const lines = [`Доступные базы знаний: ${items.length}.`];
    items.forEach((space, index) => {
      const systemTag =
        space.isSystem || space.id === KB_SYSTEM_GUIDE_SPACE_ID
          ? ' [Системное руководство по Nodus]'
          : '';
      const kindLabel =
        space.kind === 'project'
          ? `проектная${space.project?.name ? `: ${cleanLine(space.project.name, 80)}` : ''}`
          : 'корпоративная';
      lines.push(
        `${index + 1}. ${cleanLine(space.name, 120)}${systemTag} (${kindLabel}, статей: ${space.pageCount}) — spaceId: ${space.id}`,
      );
      if (space.description) {
        lines.push(`   ${cleanLine(space.description, 160)}`);
      }
    });
    lines.push(
      'Совет: для вопросов по работе в Nodus используй kb.get_tree или search.query с types: ["kb_page"] и spaceIds нужной базы — поиск внутри одной базы даёт более точные результаты.',
    );
    return { text: lines.join('\n') };
  },
});

const getTreeInput = z
  .object({
    spaceId: z.uuid(),
    parentId: z.uuid().optional(),
  })
  .strict();

/** Собирает отступное текстовое дерево опубликованных папок и статей. */
function renderKbTree(
  items: readonly KbTreeItem[],
  rootParentId: string | null,
): { lines: string[]; truncated: number; totalPublished: number } {
  const published = items.filter((item) => item.status === 'published');
  const byParent = new Map<string | null, KbTreeItem[]>();
  for (const item of published) {
    const list = byParent.get(item.parentId) ?? [];
    list.push(item);
    byParent.set(item.parentId, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title, 'ru'));
  }

  const lines: string[] = [];
  let visited = 0;
  let truncated = 0;
  const seen = new Set<string>();

  const walk = (parentId: string | null, depth: number): void => {
    const children = byParent.get(parentId) ?? [];
    for (const node of children) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      if (visited >= MAX_TREE_NODES) {
        truncated += 1;
        continue;
      }
      visited += 1;
      const indent = '  '.repeat(Math.min(depth, 6));
      const kindTag = node.kind === 'folder' ? 'Папка' : 'Статья';
      const pinTag = node.isPinned ? ' ★' : '';
      const idPart = node.kind === 'page' ? ` (pageId: ${node.id})` : ` (folderId: ${node.id})`;
      lines.push(`${indent}- [${kindTag}] ${cleanLine(node.title, 140)}${pinTag}${idPart}`);
      walk(node.id, depth + 1);
    }
  };

  walk(rootParentId, 0);
  return { lines, truncated, totalPublished: published.length };
}

export const kbGetTreeTool = defineTool({
  ...kbMeta['kb.get_tree'],
  id: 'kb.get_tree',
  title: 'База знаний: оглавление',
  description:
    'Возвращает дерево опубликованных папок и статей выбранной базы знаний по spaceId (опционально начиная с папки parentId). Позволяет сразу увидеть все темы руководства и выбрать нужную статью для чтения через kb.get_page.',
  keywords: [
    'оглавление базы знаний',
    'дерево статей',
    'разделы руководства',
    'структура бз',
    'содержание базы',
    'kb tree',
  ],
  module: 'kb',
  kind: 'read',
  featureFlag: 'kb',
  hot: true,
  input: getTreeInput,
  api: { method: 'GET', path: '/kb/spaces/:spaceId/tree' },
  build: (input) => ({
    path: `/kb/spaces/${encodeURIComponent(input.spaceId)}/tree`,
  }),
  project: (data: KbTreeResponse, input) => {
    const payload = asTyped<KbTreeResponse>(data);
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const { lines, truncated, totalPublished } = renderKbTree(items, input.parentId ?? null);
    if (lines.length === 0) {
      return {
        text: input.parentId
          ? `В выбранной папке (parentId: ${input.parentId}) опубликованных материалов не найдено.`
          : `В базе знаний (spaceId: ${input.spaceId}) пока нет опубликованных статей.`,
      };
    }
    const out = [
      `Оглавление базы знаний (spaceId: ${payload?.spaceId ?? input.spaceId}, всего узлов: ${totalPublished}):`,
      ...lines,
    ];
    if (truncated > 0) {
      out.push(`… ещё ${truncated} узлов скрыто; уточни ветку через parentId или search.query.`);
    }
    out.push('Чтобы прочитать статью целиком, вызови kb.get_page с её pageId.');
    return { text: out.join('\n') };
  },
});

const getPageInput = z
  .object({
    pageId: z.uuid(),
    section: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

/** Подбирает главу (и её вложенные подглавы, если найден H1/H2) по slug или фрагменту заголовка. */
function selectSectionRange(
  sections: readonly KbMarkdownSection[],
  query: string,
): { matched: KbMarkdownSection; slice: KbMarkdownSection[] } | null {
  const normalized = query.trim().toLowerCase().replace(/^#/, '');
  const exactIndex = sections.findIndex((s) => s.id.toLowerCase() === normalized);
  const startIndex =
    exactIndex >= 0
      ? exactIndex
      : sections.findIndex(
          (s) =>
            s.title.toLowerCase().includes(normalized) || s.id.toLowerCase().includes(normalized),
        );
  if (startIndex < 0) return null;

  const matched = sections[startIndex]!;
  const slice: KbMarkdownSection[] = [matched];
  if (matched.level > 0) {
    for (let i = startIndex + 1; i < sections.length; i += 1) {
      const next = sections[i]!;
      if (next.level > 0 && next.level <= matched.level) break;
      slice.push(next);
    }
  }
  return { matched, slice };
}

/** Собирает Markdown выбранного набора глав с заголовками. */
function formatSectionsMarkdown(slice: readonly KbMarkdownSection[]): string {
  return slice
    .map((sec) => {
      const heading = sec.level > 0 ? `${'#'.repeat(sec.level)} ${sec.title}` : '';
      return [heading, sec.bodyMarkdown].filter(Boolean).join('\n\n');
    })
    .filter(Boolean)
    .join('\n\n');
}

export const kbGetPageTool = defineTool({
  ...kbMeta['kb.get_page'],
  id: 'kb.get_page',
  title: 'База знаний: чтение статьи',
  description:
    'Читает статью базы знаний по pageId: возвращает полный текст в Markdown (или конкретную главу по параметру section — slug или фрагмент заголовка), оглавление глав и подсказку ссылки ui.open_entity.',
  keywords: [
    'прочитать статью',
    'открыть статью бз',
    'текст статьи',
    'глава руководства',
    'инструкция из бз',
    'kb get page',
  ],
  module: 'kb',
  kind: 'read',
  featureFlag: 'kb',
  hot: true,
  input: getPageInput,
  api: { method: 'GET', path: '/kb/pages/:pageId' },
  build: (input) => ({
    path: `/kb/pages/${encodeURIComponent(input.pageId)}`,
  }),
  project: (data: KbPageDetail, input) => {
    const page = asTyped<KbPageDetail>(data);
    if (!page) {
      return { text: `Статья базы знаний (${input.pageId}): пустой ответ сервера.` };
    }
    const breadcrumbPath = Array.isArray(page.breadcrumbs)
      ? page.breadcrumbs.map((crumb) => cleanLine(crumb.title, 80)).join(' / ')
      : '';
    const title = cleanLine(page.title, 160);
    const spaceName = cleanLine(page.spaceName, 100);
    const header = `Статья БЗ: «${title}» (база: ${spaceName}${breadcrumbPath ? `, путь: ${breadcrumbPath}` : ''})`;

    if (page.kind === 'folder') {
      return {
        text: [
          header,
          'Это папка-раздел без собственного текста. Посмотри вложенные статьи через kb.get_tree с parentId.',
        ].join('\n'),
      };
    }

    const markdown = (page.contentMarkdown ?? '').trim();
    const sections = splitMarkdownIntoSections(markdown);
    const headings = sections.filter((s) => s.level > 0);
    const lines: string[] = [header];

    if (headings.length > 0) {
      lines.push(
        `Главы: ${headings.map((h) => `${cleanLine(h.title, 80)} (#${h.id})`).join(' · ')}`,
      );
    }

    // Не выводим подписанные URL вложений (ADR-0043/ADR-0050): только имена файлов.
    if (Array.isArray(page.attachments) && page.attachments.length > 0) {
      const filesList = page.attachments
        .slice(0, 10)
        .map((att) => `${cleanLine(att.name, 80)} (fileId: ${att.fileId})`)
        .join(', ');
      lines.push(`Вложения статьи: ${filesList}`);
    }

    let bodyText = markdown;
    let linkSlug: string | undefined;

    if (input.section) {
      const selected = selectSectionRange(sections, input.section);
      if (!selected) {
        lines.push(
          `Глава «${cleanLine(input.section, 80)}» не найдена. Выбери slug из списка глав выше или вызови kb.get_page без параметра section.`,
        );
        lines.push(`ссылка: ui.open_entity kind="kb_page" id="${page.id}" label="${title}"`);
        return { text: lines.join('\n') };
      }
      linkSlug = selected.matched.level > 0 ? selected.matched.id : undefined;
      bodyText = formatSectionsMarkdown(selected.slice);
    }

    if (!bodyText) {
      lines.push('(Статья пока не содержит текста.)');
    } else if (bodyText.length <= MAX_PAGE_MARKDOWN_CHARS) {
      lines.push('', bodyText);
    } else {
      lines.push(
        '',
        `${bodyText.slice(0, MAX_PAGE_MARKDOWN_CHARS).trimEnd()}\n… [текст сокращён по лимиту; дочитай нужную главу через kb.get_page с параметром section из списка глав выше]`,
      );
    }

    const slugArg = linkSlug ? ` headingSlug="${linkSlug}"` : '';
    lines.push(
      '',
      `ссылка: ui.open_entity kind="kb_page" id="${page.id}" label="${title}"${slugArg}`,
    );
    return { text: lines.join('\n') };
  },
});

export const kbTools = [kbListSpacesTool, kbGetTreeTool, kbGetPageTool];
