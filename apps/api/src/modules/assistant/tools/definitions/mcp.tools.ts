import { z } from 'zod';
import { ASSISTANT_LIMITS } from '@nodus/contracts';

import { McpError, type McpClient } from '../../mcp/mcp-client.js';
import {
  defineTool,
  ToolExecutionError,
  type AssistantToolDefinition,
} from '../tool-definition.js';
import { exaTools } from './exa.tools.js';
import { formatMcpActionFields, sanitizeMcpText, validateMcpArgs } from './mcp-schema.helper.js';

/**
 * Внешние MCP-серверы как инструменты агента (ADR-0047):
 * - Exa подключается со строгими схемами поиска и чтения страниц (`exaTools`);
 * - сторонние generic MCP-инструменты по умолчанию регистрируются как `kind: 'write'`,
 *   `effect: 'irreversible'` с карточкой подтверждения (ADR-0048), валидацией `inputSchema`,
 *   ограничением размера/глубины аргументов и санитизацией описаний.
 */

/** Сервер из реестра + живой клиент с ключом в памяти. */
export interface McpServerRuntime {
  row: {
    id: string;
    name: string;
    url: string;
    enabled: boolean;
  };
  client: McpClient;
}

/** Результат сборки каталога: инструменты + сводка для системного промпта. */
export interface ExternalCatalog {
  tools: AssistantToolDefinition[];
  /** Строки вида «Сервер (N): tool1, tool2, …». */
  digest: string[];
}

/** Потолки внешнего каталога: имя инструмента и хвост описания. */
const MAX_TOOL_NAME_CHARS = 40;
const MAX_TOOL_DESCRIPTION_CHARS = 300;
const MAX_SERVER_NAME_CHARS = 80;
/** Сколько инструментов сервера грузим сразу (MCP progressive discovery). */
const HOT_PER_SERVER = 3;
/** Общий потолок внешних инструментов в первом наборе `tools`. */
const MAX_HOT_EXTERNAL = 12;
/** Сколько имён показываем в сводке промпта на сервер. */
const DIGEST_TOOLS = 8;
/** Общий бюджет времени на handshake и `tools/list` одного MCP-сервера. */
const PER_SERVER_LIST_TIMEOUT_MS = 15_000;

/** Опции сборки каталога внешних MCP-серверов. */
export interface ExternalMcpToolsOptions {
  /** Опросить только сервер с указанным слагом (`exa` для hosted Exa). */
  filterSlug?: string;
}

/** Слаг сервера для id инструмента; занятые слаги получают номер. */
function serverSlug(name: string, id: string, used: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || `server-${id.slice(0, 6)}`;
  let slug = base;
  let index = 2;
  while (used.has(slug)) {
    slug = `${base}-${index}`;
    index += 1;
  }
  used.add(slug);
  return slug;
}

/** Hosted Exa: для неё есть точные схемы и лимиты (ADR-0046). */
function isExa(url: string): boolean {
  try {
    return new URL(url).hostname === 'mcp.exa.ai';
  } catch {
    return false;
  }
}

/** Строит zod-схему с валидацией размера/глубины и сверкой с JSON Schema инструмента MCP. */
function buildGenericInput(schema: Record<string, unknown> | null) {
  return z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
    const err = validateMcpArgs(value, schema);
    if (err) {
      ctx.addIssue({ code: 'custom', message: err });
    }
  });
}

/**
 * Инструменты всех включённых MCP-серверов. Серверы опрашиваются параллельно
 * с per-server таймаутом; детерминированный порядок и слаги сохраняются.
 */
export async function externalMcpTools(
  servers: readonly McpServerRuntime[],
  signal?: AbortSignal,
  options?: ExternalMcpToolsOptions,
): Promise<ExternalCatalog> {
  if (signal?.aborted) return { tools: [], digest: [] };
  const usedSlugs = new Set<string>();
  let hasExaServer = false;
  const descriptors = servers
    .map((server) => {
      const safeServerName = sanitizeMcpText(server.row.name, MAX_SERVER_NAME_CHARS) || 'MCP';
      const slug = serverSlug(safeServerName, server.row.id, usedSlugs);
      const exaServer = isExa(server.row.url);
      if (exaServer) {
        if (hasExaServer) return null;
        hasExaServer = true;
      }
      return { server, safeServerName, slug, exaServer };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .filter((entry) => {
      if (!options?.filterSlug) return true;
      return entry.exaServer ? options.filterSlug === 'exa' : entry.slug === options.filterSlug;
    });

  const listedPerServer = await Promise.all(
    descriptors.map(async (entry) => {
      if (entry.exaServer) {
        return { entry, listed: null as Awaited<ReturnType<McpClient['listTools']>> | null };
      }
      const perServerSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(PER_SERVER_LIST_TIMEOUT_MS)])
        : AbortSignal.timeout(PER_SERVER_LIST_TIMEOUT_MS);
      try {
        if (typeof entry.server.client.initialize === 'function') {
          await entry.server.client.initialize(perServerSignal);
        }
        const listed = await entry.server.client.listTools(perServerSignal);
        return { entry, listed };
      } catch {
        return { entry, listed: undefined };
      }
    }),
  );

  const tools: AssistantToolDefinition[] = [];
  const digest: string[] = [];
  let hotExternal = 0;
  for (const { entry, listed } of listedPerServer) {
    if (listed === undefined) continue;
    const { server, safeServerName, slug, exaServer } = entry;
    const serverTools: AssistantToolDefinition[] = [];
    if (exaServer) {
      const exa = exaTools(server.client);
      serverTools.push(...exa);
      hotExternal += exa.length;
    } else if (listed) {
      let hotOnServer = 0;
      const usedNames = new Set<string>();
      for (const descriptor of listed) {
        const baseName =
          descriptor.name.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, MAX_TOOL_NAME_CHARS) || 'tool';
        let name = baseName;
        let suffix = 2;
        while (usedNames.has(name)) {
          name = `${baseName.slice(0, MAX_TOOL_NAME_CHARS - 4)}_${suffix}`;
          suffix += 1;
        }
        usedNames.add(name);
        const safeDesc = descriptor.description
          ? sanitizeMcpText(descriptor.description, MAX_TOOL_DESCRIPTION_CHARS)
          : '';
        const description = safeDesc ? ` — ${safeDesc}` : '';
        const hot = hotExternal < MAX_HOT_EXTERNAL && hotOnServer < HOT_PER_SERVER;
        if (hot) {
          hotExternal += 1;
          hotOnServer += 1;
        }
        serverTools.push(
          defineTool({
            id: `ext.${slug}.${name}`,
            title: `${safeServerName}: ${name}`,
            description: `${safeServerName}: внешний инструмент MCP (требует подтверждения)${description}`,
            keywords: [safeServerName.toLowerCase(), name.toLowerCase(), 'mcp', 'внешний'],
            module: 'ext',
            kind: 'write',
            effect: 'irreversible',
            hot,
            input: buildGenericInput(descriptor.inputSchema),
            card: {
              title: `${safeServerName}: ${name}`,
              summary: () => `Выполнить внешний инструмент «${name}» на сервере ${safeServerName}`,
              fields: (input) => formatMcpActionFields(safeServerName, name, input),
              consequences:
                'Запрос отправляется на внешний MCP-сервер. Автоматическая отмена невозможна.',
            },
            handler: async (input, ctx) => {
              if (ctx.hasSensitiveRead?.()) {
                throw new ToolExecutionError(
                  'ASSISTANT_EXTERNAL_BLOCKED',
                  'Внешние инструменты отключены после чтения вложений и закрытых документов.',
                );
              }
              const result = await server.client.callTool(
                descriptor.name,
                input as Record<string, unknown>,
                ctx.signal,
              );
              if (result.isError) {
                throw new McpError(
                  `${safeServerName}: ${server.client.redact(result.text) || 'инструмент вернул ошибку'}`,
                  'tool',
                );
              }
              return { text: result.text.slice(0, ASSISTANT_LIMITS.maxToolResultChars) };
            },
          }),
        );
      }
    }
    digest.push(
      `${safeServerName} (${serverTools.length}): ${serverTools
        .slice(0, DIGEST_TOOLS)
        .map((item) => item.title)
        .join(', ')}${serverTools.length > DIGEST_TOOLS ? ', …' : ''}`,
    );
    tools.push(...serverTools);
  }
  return { tools, digest };
}

/** Человеческое название внешнего инструмента для строки вызова в ленте. */
export function externalToolTitle(id: string): string | null {
  if (!id.startsWith('ext.')) return null;
  const parts = id.split('.');
  const tool = parts.at(-1) ?? id;
  if (tool === 'web_search_exa') return 'Интернет: поиск';
  if (tool === 'web_fetch_exa') return 'Интернет: страница';
  const server = (parts[1] ?? '').replace(/-/g, ' ');
  return server ? `${server}: ${tool}` : `Внешний инструмент: ${tool}`;
}
