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
import { defineTool, ToolExecutionError, type ToolRequest } from '../tool-definition.js';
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
    case 'project_node':
      return [
        cleanText(hit.meta.kindName),
        cleanText(hit.meta.code),
        cleanText(hit.meta.projectName),
      ]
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
    case 'file':
      return [
        hit.meta.ext ? hit.meta.ext.toUpperCase() : null,
        cleanText(hit.meta.contextLabel),
        cleanText(hit.meta.projectName),
      ]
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
    const slug = hit.matchMeta?.headingSlug ? cleanText(hit.matchMeta.headingSlug, 80) : '';
    const sectionArg = slug ? ` section="${slug}"` : '';
    const headingArg = slug ? ` headingSlug="${slug}"` : '';
    return `прочитать: kb.get_page pageId="${hit.id}"${sectionArg}; ссылка: ui.open_entity kind="kb_page" id="${hit.id}"${headingArg}`;
  }
  if (hit.type === 'project_node') {
    return `ссылка: ui.open_entity kind="project" id="${hit.meta.projectId}" (папка ${hit.id})`;
  }
  if (hit.type === 'file') {
    return `прочитать: files.extract_text fileId="${hit.id}"`;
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
    const slug = hit.matchMeta.headingSlug ? ` (#${cleanText(hit.matchMeta.headingSlug, 80)})` : '';
    lines.push(`   раздел: ${cleanText(hit.matchMeta.headingTitle)}${slug}`);
  }
  lines.push(`   ${nextStepLine(hit)}`);
  return lines;
}

const searchInput = z
  .object({
    query: z.string().trim().min(2).max(200),
    mode: z.enum(['instant', 'semantic']).default('instant'),
    types: z.array(searchSourceTypeSchema).min(1).max(8).optional(),
    projectId: z.uuid().optional(),
    conversationId: z.uuid().optional(),
    spaceIds: z.array(z.uuid()).min(1).max(50).optional(),
    from: z.union([z.iso.datetime({ offset: true }), z.iso.date()]).optional(),
    to: z.union([z.iso.datetime({ offset: true }), z.iso.date()]).optional(),
    limit: z.number().int().min(1).max(10).default(6),
  })
  .strict();

type SearchQueryInput = z.infer<typeof searchInput>;

/** Собирает GET-запрос `/search` с принудительным `excludeConfidential=true`. */
function buildSearchRequest(
  input: SearchQueryInput,
  modeOverride?: 'instant' | 'semantic',
): ToolRequest {
  return {
    path: '/search',
    query: {
      q: input.query,
      mode: modeOverride ?? input.mode,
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
  };
}

/** Форматирует ответ `/search` в компактную текстовую проекцию для модели. */
function projectSearchResponse(
  data: SearchResponse,
  input: SearchQueryInput,
  notice?: string,
): { text: string } {
  const payload = asTyped<SearchResponse>(data);
  if (!payload) {
    return { text: `Поиск «${cleanText(input.query, 200)}»: пустой ответ сервера.` };
  }
  const mode = payload.mode ?? input.mode;
  const total = typeof payload.total === 'number' ? payload.total : 0;
  const header = `Поиск «${cleanText(input.query, 200)}» (${mode}): найдено ${total}${payload.totalCapped ? '+' : ''}.`;
  const lines = [header];
  if (notice) lines.push(notice);
  if (payload.degradedToInstant) {
    lines.push('Умный поиск временно недоступен — показаны точные совпадения.');
  }
  if (payload.correctedQuery) {
    lines.push(
      `Показаны результаты для «${cleanText(payload.correctedQuery, 200)}» (автосмена раскладки).`,
    );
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
}

export const searchQueryTool = defineTool({
  ...searchMeta['search.query'],
  id: 'search.query',
  title: 'Поиск по порталу',
  description:
    'Единый поиск по задачам, письмам, сообщениям, проектам, сотрудникам и Базе знаний. При пустом instant-поиске автоматически повторяет запрос в умном режиме semantic с теми же фильтрами (в т.ч. в пределах одной базы через spaceIds).',
  keywords: [
    'поиск по порталу',
    'найди',
    'где обсуждали',
    'упоминание',
    'поищи',
    'письмо',
    'регламент',
    'база знаний',
    'руководство',
    'инструкция',
    'search portal',
    'semantic',
  ],
  module: 'search',
  kind: 'read',
  featureFlag: 'assistant',
  hot: true,
  input: searchInput,
  api: { method: 'GET', path: '/search' },
  build: (input) => buildSearchRequest(input),
  project: (data: SearchResponse, input): { text: string } => projectSearchResponse(data, input),
  handler: async (input, ctx) => {
    if (!ctx.callApi) {
      throw new ToolExecutionError('ASSISTANT_TOOL_INVALID', 'Внутренний вызов API недоступен');
    }

    let effectiveMode: 'instant' | 'semantic' = input.mode;
    let notice: string | undefined;

    if (
      effectiveMode === 'semantic' &&
      ctx.semanticSearchBudget &&
      !ctx.semanticSearchBudget.tryConsume()
    ) {
      effectiveMode = 'instant';
      notice = 'Достигнут лимит умного поиска за ход (2) — выполнен быстрый поиск (instant).';
    }

    const first = await ctx.callApi(buildSearchRequest(input, effectiveMode));
    if (!first.ok) throw new ToolExecutionError(first.errorCode, first.message);

    const firstPayload = asTyped<SearchResponse>(first.data);
    const firstItems = Array.isArray(firstPayload?.items) ? firstPayload.items : [];

    // Авто-fallback (#1209): если быстрый поиск ничего не нашёл, а умный поиск доступен,
    // сам инструмент повторяет запрос по смыслу (`semantic`) с теми же фильтрами
    // (в т.ч. `spaceIds`), чтобы даже дешёвая LLM не сдавалась после пустого instant.
    if (
      effectiveMode === 'instant' &&
      firstItems.length === 0 &&
      firstPayload?.hint !== 'index_empty' &&
      firstPayload?.semanticAvailable !== false &&
      (!ctx.semanticSearchBudget || ctx.semanticSearchBudget.tryConsume())
    ) {
      const semantic = await ctx.callApi(buildSearchRequest(input, 'semantic'));
      if (semantic.ok) {
        const semanticPayload = asTyped<SearchResponse>(semantic.data);
        if (semanticPayload) {
          return projectSearchResponse(
            semanticPayload,
            { ...input, mode: 'semantic' },
            'Точных совпадений не нашлось — автоматически выполнен умный поиск по смыслу (semantic).',
          );
        }
      }
    }

    return projectSearchResponse(
      first.data as SearchResponse,
      { ...input, mode: effectiveMode },
      notice,
    );
  },
});

export const searchTools = [searchQueryTool];
