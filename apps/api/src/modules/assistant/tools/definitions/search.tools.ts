import { z } from 'zod';
import {
  SEARCH_SNIPPET_END,
  SEARCH_SNIPPET_START,
  searchSourceTypeSchema,
  ui,
  type SearchHit,
  type SearchResponse,
} from '@nodus/contracts';

import { clip } from '../projections.js';
import { defineTool } from '../tool-definition.js';
import { searchMeta } from './meta/search.meta.js';

/** Сниппет без служебных маркеров подсветки: модель читает обычный текст. */
function cleanSnippet(snippet: string): string {
  return snippet.replaceAll(SEARCH_SNIPPET_START, '').replaceAll(SEARCH_SNIPPET_END, '').trim();
}

/** Мета строки выдачи: что это за сущность и по каким полям её узнать. */
function metaLine(hit: SearchHit): string {
  switch (hit.type) {
    case 'task':
      return [
        hit.meta.number ? `№ ${hit.meta.number}` : 'номер не присвоен',
        hit.meta.projectName ?? null,
        hit.meta.deadline ? `срок ${hit.meta.deadline.slice(0, 10)}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'letter':
      return [hit.meta.regNumber ?? 'без рег. номера', hit.meta.counterpartyName ?? null]
        .filter(Boolean)
        .join(' · ');
    case 'message':
      return [
        hit.meta.conversationLabel,
        hit.meta.authorName ?? 'автор неизвестен',
        `seq ${hit.meta.seq}`,
      ].join(' · ');
    case 'project':
      return [hit.meta.code ?? 'без кода', hit.meta.status].filter(Boolean).join(' · ');
    case 'employee':
      return [
        hit.meta.positionName ?? null,
        hit.meta.departmentName ?? null,
        hit.meta.email ?? null,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'kb_page':
      return [hit.meta.spaceName, hit.meta.pathLabel].filter(Boolean).join(' · ');
  }
}

/** Куда вести модель после строки: ui.open_entity или точечное дочитывание файла. */
function nextStepLine(hit: SearchHit): string {
  if (hit.type === 'message') {
    return `ссылка: ui.open_entity kind="conversation" id="${hit.meta.conversationId}" (messageId ${hit.meta.messageId})`;
  }
  if (hit.type === 'kb_page') return 'статья базы знаний: открой её в разделе «База знаний»';
  return `ссылка: ui.open_entity kind="${hit.type}" id="${hit.id}"`;
}

/** Форматирует одну строку выдачи. */
function hitLines(hit: SearchHit, index: number): string[] {
  const lines = [`${index + 1}. ${ui.search.types[hit.type]} · ${clip(hit.title, 160)}`];
  const meta = metaLine(hit);
  if (meta) lines.push(`   ${meta}`);
  const snippet = cleanSnippet(hit.snippet);
  if (snippet) lines.push(`   ${clip(snippet, 360)}`);
  if (hit.matchMeta?.page || hit.matchMeta?.fileName) {
    const file = [hit.matchMeta.fileName, hit.matchMeta.page ? `стр. ${hit.matchMeta.page}` : null]
      .filter(Boolean)
      .join(', ');
    lines.push(`   вложение: ${file}`);
  }
  if (hit.matchMeta?.headingTitle) lines.push(`   раздел: ${hit.matchMeta.headingTitle}`);
  lines.push(`   ${nextStepLine(hit)}`);
  return lines;
}

const searchInput = z
  .object({
    query: z.string().trim().min(2).max(200),
    mode: z.enum(['instant', 'semantic']).default('instant'),
    types: z.array(searchSourceTypeSchema).min(1).max(6).optional(),
    projectId: z.uuid().optional(),
    conversationId: z.uuid().optional(),
    spaceIds: z.array(z.uuid()).min(1).max(50).optional(),
    from: z.union([z.iso.datetime({ offset: true }), z.iso.date()]).optional(),
    to: z.union([z.iso.datetime({ offset: true }), z.iso.date()]).optional(),
    limit: z.number().int().min(1).max(20).default(10),
  })
  .strict();

export const searchQueryTool = defineTool({
  ...searchMeta['search.query'],
  id: 'search.query',
  title: 'Поиск по порталу',
  description:
    'Единый поиск по задачам, письмам, сообщениям, проектам, сотрудникам и Базе знаний. Возвращает тип, номер/название, сниппет, id и страницу вложения. Начинай поиск информации с него, а не с перебора списков.',
  keywords: [
    'поиск по порталу',
    'найди',
    'где обсуждали',
    'упоминание',
    'поищи',
    'письмо',
    'регламент',
    'база знаний',
    'search portal',
    'semantic',
  ],
  module: 'search',
  kind: 'read',
  featureFlag: 'assistant',
  hot: true,
  input: searchInput,
  api: { method: 'GET', path: '/search' },
  build: (input) => ({
    path: '/search',
    query: {
      q: input.query,
      mode: input.mode,
      ...(input.types ? { types: input.types.join(',') } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.spaceIds ? { spaceIds: input.spaceIds.join(',') } : {}),
      ...(input.from ? { from: input.from } : {}),
      ...(input.to ? { to: input.to } : {}),
      limit: String(input.limit),
    },
  }),
  project: (data: SearchResponse, input): { text: string } => {
    const header = `Поиск «${input.query}» (${data.mode}): найдено ${data.total}${data.totalCapped ? '+' : ''}.`;
    const lines = [header];
    if (data.degradedToInstant) {
      lines.push('Умный поиск временно недоступен — показаны точные совпадения.');
    }
    if (data.items.length === 0) {
      const hint =
        data.hint === 'stopwords'
          ? ' Запрос состоит из служебных слов — уточните формулировку.'
          : data.hint === 'index_empty'
            ? ' Индекс поиска пока пуст.'
            : '';
      lines.push(`Ничего не найдено.${hint}`);
      return { text: lines.join('\n') };
    }
    data.items.forEach((hit, index) => lines.push(...hitLines(hit as SearchHit, index)));
    if (data.nextCursor) lines.push('Есть ещё совпадения — уточните запрос или фильтры.');
    return { text: lines.join('\n') };
  },
});

export const searchTools = [searchQueryTool];
