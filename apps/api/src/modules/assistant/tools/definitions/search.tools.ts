import { z } from 'zod';
import {
  SEARCH_SNIPPET_END,
  SEARCH_SNIPPET_START,
  searchSourceTypeSchema,
  ui,
  type SearchHit,
  type SearchResponse,
  type SearchSourceType,
} from '@nodus/contracts';

import { asTyped, clip } from '../projections.js';
import { defineTool } from '../tool-definition.js';
import { searchMeta } from './meta/search.meta.js';

/** Любое поле выдачи — одной строкой: переводы строк/разметка не должны
 *  подделывать строки протокола (prompt injection в названии беседы/файла). */
function cleanText(value: string | null | undefined, max = 160): string {
  return clip((value ?? '').replace(/\s+/g, ' ').trim(), max);
}

/** Сниппет без служебных маркеров подсветки: модель читает обычный текст. */
function cleanSnippet(snippet: string): string {
  return cleanText(
    snippet.replaceAll(SEARCH_SNIPPET_START, '').replaceAll(SEARCH_SNIPPET_END, ''),
    240,
  );
}

/** Мета строки выдачи: что это за сущность и по каким полям её узнать. */
function metaLine(hit: SearchHit): string {
  switch (hit.type) {
    case 'task':
      return [
        hit.meta.number ? `№ ${hit.meta.number}` : 'номер не присвоен',
        cleanText(hit.meta.projectName),
        hit.meta.deadline ? `срок ${hit.meta.deadline.slice(0, 10)}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'letter':
      return [
        cleanText(hit.meta.regNumber) || 'без рег. номера',
        cleanText(hit.meta.counterpartyName),
      ]
        .filter(Boolean)
        .join(' · ');
    case 'message':
      return [
        cleanText(hit.meta.conversationLabel),
        cleanText(hit.meta.authorName) || 'автор неизвестен',
        `seq ${hit.meta.seq}`,
      ].join(' · ');
    case 'project':
      return [cleanText(hit.meta.code) || 'без кода', cleanText(hit.meta.status)]
        .filter(Boolean)
        .join(' · ');
    case 'employee':
      return [
        cleanText(hit.meta.positionName),
        cleanText(hit.meta.departmentName),
        cleanText(hit.meta.email),
      ]
        .filter(Boolean)
        .join(' · ');
    case 'kb_page':
      return [cleanText(hit.meta.spaceName), cleanText(hit.meta.pathLabel)]
        .filter(Boolean)
        .join(' · ');
  }
}

/** Куда вести модель после строки: ui.open_entity или точечное дочитывание файла. */
function nextStepLine(hit: SearchHit): string {
  if (hit.type === 'message') {
    return `ссылка: ui.open_entity kind="conversation" id="${hit.meta.conversationId}" (messageId ${hit.meta.messageId})`;
  }
  if (hit.type === 'kb_page') {
    return `статья базы знаний (id ${hit.id}): открой её в разделе «База знаний»`;
  }
  return `ссылка: ui.open_entity kind="${hit.type}" id="${hit.id}"`;
}

/** Форматирует одну строку выдачи. */
function hitLines(hit: SearchHit, index: number): string[] {
  const lines = [`${index + 1}. ${ui.search.types[hit.type]} · ${cleanText(hit.title)}`];
  const meta = metaLine(hit);
  if (meta) lines.push(`   ${meta}`);
  if (hit.matchSource) lines.push(`   источник: ${hit.matchSource}`);
  if (typeof hit.relevanceScore === 'number') {
    lines.push(`   релевантность: ${hit.relevanceScore.toFixed(2)}`);
  }
  const snippet = cleanSnippet(hit.snippet);
  if (snippet) lines.push(`   ${snippet}`);
  if (hit.matchMeta?.page || hit.matchMeta?.fileName) {
    const file = [
      cleanText(hit.matchMeta.fileName),
      hit.matchMeta.page ? `стр. ${hit.matchMeta.page}` : null,
    ]
      .filter(Boolean)
      .join(', ');
    lines.push(`   вложение: ${file}`);
  }
  if (hit.matchMeta?.headingTitle) {
    lines.push(`   раздел: ${cleanText(hit.matchMeta.headingTitle)}`);
  }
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
    limit: z.number().int().min(1).max(10).default(6),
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
      ...(input.types ? { types: [...new Set(input.types)].join(',') } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.spaceIds ? { spaceIds: [...new Set(input.spaceIds)].join(',') } : {}),
      ...(input.from ? { from: input.from } : {}),
      ...(input.to ? { to: input.to } : {}),
      // В облачную LLM не отправляем конфиденциальные тексты (ADR-0044/0050).
      excludeConfidential: 'true',
      limit: String(input.limit),
    },
  }),
  project: (data: SearchResponse, input): { text: string } => {
    const payload = asTyped<SearchResponse>(data);
    if (!payload) {
      return { text: `Поиск «${cleanText(input.query, 200)}»: пустой ответ сервера.` };
    }
    const mode = payload.mode ?? input.mode;
    const total = typeof payload.total === 'number' ? payload.total : 0;
    const header = `Поиск «${cleanText(input.query, 200)}» (${mode}): найдено ${total}${payload.totalCapped ? '+' : ''}.`;
    const lines = [header];
    if (payload.degradedToInstant) {
      lines.push('Умный поиск временно недоступен — показаны точные совпадения.');
    }
    const facets = Object.entries(payload.facets?.types ?? {}).filter(([, count]) => count > 0);
    if (facets.length > 0) {
      lines.push(
        `Типы: ${facets
          .map(([type, count]) => `${ui.search.types[type as SearchSourceType]} ${count}`)
          .join(', ')}.`,
      );
    }
    const items = Array.isArray(payload.items) ? payload.items : [];
    if (items.length === 0) {
      const hint =
        payload.hint === 'stopwords'
          ? ' Запрос состоит из служебных слов — уточните формулировку.'
          : payload.hint === 'index_empty'
            ? ' Индекс поиска пока пуст.'
            : '';
      lines.push(`Ничего не найдено.${hint}`);
      return { text: lines.join('\n') };
    }
    items.forEach((hit, index) => lines.push(...hitLines(hit as SearchHit, index)));
    if (payload.nextCursor) lines.push('Есть ещё совпадения — уточните запрос или фильтры.');
    return { text: lines.join('\n') };
  },
});

export const searchTools = [searchQueryTool];
