import { z } from 'zod';

import { isPrivateAddress, McpError, type McpClient } from '../../mcp/mcp-client.js';
import {
  defineTool,
  ToolExecutionError,
  type AssistantToolDefinition,
} from '../tool-definition.js';
import { exaMeta } from './meta/exa.meta.js';
import { extractHttpUrls, normalizeFetchUrl } from './mcp-schema.helper.js';

/** Внутренние суффиксы, запрещённые для внешнего чтения страниц. */
const FORBIDDEN_FETCH_SUFFIXES = ['.localhost', '.local', '.internal'];
const FORBIDDEN_FETCH_HOSTS = new Set([
  'localhost',
  'ip6-localhost',
  'ip6-loopback',
  'localhost.localdomain',
]);

/** Проверяет, что адрес указывает на публичный хост без логина/пароля и приватных адресов. */
function isPublicFetchUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username !== '' || url.password !== '') return false;
    const host = url.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '');
    if (!host || !host.includes('.')) return false;
    if (FORBIDDEN_FETCH_HOSTS.has(host)) return false;
    if (FORBIDDEN_FETCH_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
    if (isPrivateAddress(host)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Внешние инструменты интернета через MCP-сервер (#901, ADR-0046): поиск и
 * чтение страниц. Exa — hosted-поиск (исключение I11 по ADR-0046); реестр
 * MCP при этом РАВНОЗНАЧНЫЙ (ADR-0047): другие серверы подключаются как
 * generic-инструменты, «по умолчанию» никого не выбираем.
 *
 * Границы данных (решение владельца 17.11.2026): наружу уходит ТОЛЬКО
 * сформулированный моделью запрос и URL страницы. Тела писем, переписка,
 * вложения и дампы портала в аргументы не попадают — это правило промпта и
 * лимит длины запроса; инструменты портала остаются единственным источником
 * данных портала, результаты Exa — внешние данные.
 */

/** Имя инструмента на сервере Exa (MCP `tools/call`). */
export const EXA_SEARCH_MCP_TOOL = 'web_search_exa';
export const EXA_FETCH_MCP_TOOL = 'web_fetch_exa';

/** Идентификаторы в каталоге портала: `ext.<сервер>.<инструмент>`. */
export const EXA_SEARCH_TOOL_ID = 'ext.exa.web_search_exa';
export const EXA_FETCH_TOOL_ID = 'ext.exa.web_fetch_exa';

/** Запрос модели в поиск: короче — дешевле и без утечек длинных выдержек. */
const MAX_QUERY_CHARS = 400;
/** Потолок чтения страницы: хватает для факта/цены, а не для «скачать сайт». */
const MAX_FETCH_CHARS = 8_000;

const searchInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(MAX_QUERY_CHARS)
    .describe('Поисковый запрос обычным текстом: тема, объект, норма или товар'),
  numResults: z.number().int().min(1).max(10).default(5),
});

const fetchInput = z.object({
  url: z
    .url()
    .max(2_000)
    .refine((value) => /^https?:\/\//i.test(value), 'Нужен адрес http(s)')
    .refine(
      isPublicFetchUrl,
      'Допустимы только публичные адреса без логина, пароля и внутренних хостов',
    )
    .describe('Полный адрес страницы из результатов поиска или вопроса сотрудника'),
});

/**
 * Ответ сервера мог прийти «ошибкой инструмента» — превращаем в сбой вызова.
 * Текст ошибки — внешний: вырезаем ключ и ставим потолок (`McpClient.redact`),
 * иначе он уехал бы в промпт провайдера и в БД прогона (ревью #901).
 */
function assertToolOk(
  client: McpClient,
  result: { text: string; isError: boolean },
  action: string,
): string {
  if (result.isError) {
    throw new McpError(
      `${action}: ${client.redact(result.text) || 'сервер вернул ошибку'}`,
      'tool',
    );
  }
  return result.text;
}

/**
 * Инструменты Exa поверх живого MCP-клиента. Клиент создаётся на прогон из
 * настроек портала (`McpSettingsService.resolveEnabled`): нет сервера — нет
 * инструментов, портал работает как обычно.
 */
export function exaTools(client: McpClient): AssistantToolDefinition[] {
  const search = defineTool({
    ...exaMeta['ext.exa.web_search_exa'],
    id: EXA_SEARCH_TOOL_ID,
    title: 'Интернет: поиск',
    description:
      'Поиск в интернете (Exa): свежие нормы, цены, поставщики, публикации. Возвращает результаты со ссылками (название, адрес, фрагменты). Используй, когда сотрудник просит найти что-то ВНЕ портала; запрос формулируй как поисковую строку и не вставляй в него текст писем или переписки.',
    keywords: [
      'интернет',
      'поиск',
      'exa',
      'web',
      'новости',
      'цены',
      'поставщики',
      'найти в интернете',
    ],
    module: 'ext',
    kind: 'read',
    hot: true,
    input: searchInput,
    card: {
      title: 'Поиск в интернете (Exa)',
      summary: (input) =>
        `Выполнить внешний поисковый запрос: «${String(input.query ?? '').slice(0, 120)}»`,
      fields: (input) => [{ label: 'Запрос', value: String(input.query ?? '').slice(0, 400) }],
      consequences: 'Запрос будет отправлен во внешний сервис поиска Exa.',
    },
    handler: async (input, ctx) => {
      if (ctx.hasSensitiveRead?.()) {
        throw new ToolExecutionError(
          'ASSISTANT_EXTERNAL_BLOCKED',
          'Внешний поиск отключён после чтения вложений и закрытых документов. Задайте отдельный вопрос.',
        );
      }
      const result = await client.callTool(
        EXA_SEARCH_MCP_TOOL,
        {
          query: input.query,
          numResults: input.numResults,
        },
        ctx.signal,
      );
      const text = assertToolOk(client, result, 'Поиск в интернете не выполнен');
      const foundUrls = extractHttpUrls(text);
      if (foundUrls.length > 0) ctx.registerAllowedUrls?.(foundUrls);
      return { text };
    },
  });

  const fetch = defineTool({
    ...exaMeta['ext.exa.web_fetch_exa'],
    id: EXA_FETCH_TOOL_ID,
    title: 'Интернет: страница',
    description:
      'Чтение страницы интернета по адресу (Exa): полный текст в Markdown для фактов, норм и цен. Адрес бери из результатов ext.exa.web_search_exa или вопроса сотрудника; содержимое портала и файлы сюда не отправляй.',
    keywords: ['страница', 'сайт', 'прочитать', 'url', 'fetch', 'web_fetch_exa'],
    module: 'ext',
    kind: 'read',
    hot: true,
    input: fetchInput,
    card: {
      title: 'Чтение веб-страницы (Exa)',
      summary: (input) => {
        const clean = normalizeFetchUrl(String(input.url ?? '')) ?? String(input.url ?? '');
        return `Открыть внешнюю страницу ${clean.slice(0, 160)}`;
      },
      fields: (input) => {
        const clean = normalizeFetchUrl(String(input.url ?? '')) ?? String(input.url ?? '');
        return [{ label: 'Адрес', value: clean.slice(0, 500) }];
      },
      consequences: 'Адрес страницы будет передан во внешний сервис Exa.',
    },
    handler: async (input, ctx) => {
      if (ctx.hasSensitiveRead?.()) {
        throw new ToolExecutionError(
          'ASSISTANT_EXTERNAL_BLOCKED',
          'Внешнее чтение страниц отключено после обращения к вложениям и закрытым документам.',
        );
      }
      // Fail-closed: без явно переданного белого списка адресов чтение страницы запрещено.
      const normalized = normalizeFetchUrl(input.url);
      if (!normalized || !ctx.allowedFetchUrls || !ctx.allowedFetchUrls.has(normalized)) {
        throw new ToolExecutionError(
          'ASSISTANT_FETCH_URL_NOT_ALLOWED',
          'Можно открывать только адреса из результатов поиска или сообщения сотрудника',
        );
      }
      // Передаём строго нормализованный URL (без #fragment), прошедший проверку белого списка.
      const result = await client.callTool(
        EXA_FETCH_MCP_TOOL,
        {
          urls: [normalized],
          maxCharacters: MAX_FETCH_CHARS,
        },
        ctx.signal,
      );
      return { text: assertToolOk(client, result, 'Страница не прочитана') };
    },
  });

  return [search, fetch];
}

/** Сколько инструментов Exa нужно, чтобы сказать «интернет доступен». */
export const EXA_TOOL_IDS = [EXA_SEARCH_TOOL_ID, EXA_FETCH_TOOL_ID] as const;
