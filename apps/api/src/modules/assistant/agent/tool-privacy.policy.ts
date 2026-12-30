import type { LlmMessage } from '../providers/llm-provider.port.js';
import { asToolData } from '../tools/tool-data.js';

/**
 * Политика изоляции чувствительных данных инструментов ассистента (ADR-0044/0050):
 * - список инструментов, чьи ответы не попадают целиком в журнал прогона и сжатие;
 * - классификация источников taint и чувствительных чтений вложений;
 * - санитизация `tool`-сообщений перед суммаризацией контекста.
 */

/** Инструменты, чьи результаты содержат текст документов/переписки/карточек и сокращаются в журнале и сжатии. */
export const PRIVATE_PREVIEW_TOOLS: ReadonlySet<string> = new Set([
  'files.extract_text',
  'files.search_in_file',
  'files.read_pages',
  'search.query',
  'kb.get_page',
  'kb.get_tree',
  'kb.list_spaces',
  'chat.messages',
  'chat.conversations',
  'chat.members',
  'directory.get_user',
  'directory.find_users',
  'directory.birthdays',
  'letters.get',
  'letters.list',
  'letters.history',
  'letters.attachments',
  'letters.relations',
  'tasks.get',
  'tasks.list',
  'tasks.search',
  'tasks.history',
  'tasks.relations',
  'tasks.time_summary',
  'projects.get',
  'projects.list',
  'projects.structure',
  'projects.members',
  'counterparties.get',
  'counterparties.list',
]);

/** Инструменты чтения содержимого файлов/вложений: после них внешние MCP-вызовы в этом прогоне блокируются. */
const SENSITIVE_FILE_TOOLS: ReadonlySet<string> = new Set([
  'files.extract_text',
  'files.search_in_file',
  'files.read_pages',
]);

/** Префиксы инструментов, чтение через которые переводит прогон в режим повышенного контроля (tainted). */
const TAINTING_PREFIXES = [
  'files.',
  'letters.',
  'tasks.',
  'projects.',
  'chat.',
  'kb.',
  'search.',
  'counterparties.',
  'directory.',
  'notifications.',
  'ext.',
] as const;

/** Проверяет, читает ли инструмент содержимое файла/вложения. */
export function isSensitiveFileTool(toolId: string): boolean {
  return SENSITIVE_FILE_TOOLS.has(toolId);
}

/** Проверяет, переводит ли чтение этого инструмента прогон в режим повышенного контроля. */
export function isTaintingReadTool(toolId: string): boolean {
  return TAINTING_PREFIXES.some((prefix) => toolId.startsWith(prefix));
}

/** Проверяет, требует ли инструмент обязательного подтверждения в прогоне с прочитанными данными. */
export function requiresConfirmationWhenTainted(toolId: string): boolean {
  return toolId === 'memory.save' || toolId === 'memory.forget' || toolId.startsWith('ext.');
}

/**
 * Заменяет в копии истории содержимое `role: 'tool'` от `PRIVATE_PREVIEW_TOOLS` на безопасную заглушку,
 * чтобы тексты вложений и чувствительных карточек не попадали в суммаризатор и чекпоинт БД.
 */
export function redactPrivateToolMessages(messages: readonly LlmMessage[]): LlmMessage[] {
  const callTools = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.tool_calls) continue;
    for (const call of message.tool_calls) {
      let target = call.function.name;
      if (target === 'tools.call') {
        try {
          const parsed = JSON.parse(call.function.arguments) as { toolId?: unknown };
          if (typeof parsed.toolId === 'string') {
            const trimmed = parsed.toolId.trim();
            if (trimmed) target = trimmed;
          }
        } catch {
          // Невалидный JSON аргументов оставляем с именем tools.call.
        }
      }
      callTools.set(call.id, target);
    }
  }

  return messages.map((message) => {
    if (message.role !== 'tool') return message;
    const toolId = callTools.get(message.tool_call_id) ?? 'tool';
    if (!PRIVATE_PREVIEW_TOOLS.has(toolId) && !toolId.startsWith('files.')) {
      return message;
    }
    return {
      ...message,
      content: asToolData(toolId, 'Содержимое ответа инструмента скрыто при сжатии контекста.'),
    };
  });
}
