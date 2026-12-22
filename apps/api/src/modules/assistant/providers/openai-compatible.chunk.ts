import { LlmProviderError, type LlmStreamEvent, type LlmToolCall } from './llm-provider.port.js';
import { redactProviderSecret } from './provider-http.helpers.js';

/** Потолки разбора tool calls внутри одного стримингового ответа провайдера. */
const MAX_TOOL_CALLS_PER_RESPONSE = 64;
const MAX_TOOL_NAME_CHARS = 128;
const MAX_TOOL_ARGS_CHARS = 64 * 1024;

/** Ответ Chat Completions (стриминговый чанк) — только читаемые поля. */
interface ChatChunk {
  choices?: {
    index?: number;
    delta?: {
      content?: string | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
      tool_calls?: {
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number } | null;
    prompt_cache_hit_tokens?: number;
    cache_read_input_tokens?: number;
  } | null;
  error?: { message?: string } | string;
}

/**
 * Разбирает один JSON-кадр SSE OpenAI Chat Completions, накапливает фрагменты `tool_calls`
 * в `calls` с жёсткими лимитами и возвращает события потока + обновлённый `finishReason`.
 */
export function parseOpenAiChatFrame(
  frameData: string,
  calls: Map<number, LlmToolCall>,
  apiKey: string | null,
): { events: LlmStreamEvent[]; finishReason: string | null } {
  if (frameData === '[DONE]') return { events: [], finishReason: null };
  let chunk: ChatChunk;
  try {
    chunk = JSON.parse(frameData) as ChatChunk;
  } catch {
    return { events: [], finishReason: null };
  }
  if (chunk.error) {
    const raw =
      typeof chunk.error === 'string' ? chunk.error : (chunk.error.message ?? 'provider error');
    const redacted = redactProviderSecret(raw, apiKey);
    const isContextOverflow = /context.{0,30}(length|window|limit)|maximum context/i.test(redacted);
    throw new LlmProviderError(
      'provider_error',
      isContextOverflow ? 'Превышен размер контекста модели' : 'Провайдер вернул ошибку',
    );
  }
  const events: LlmStreamEvent[] = [];
  let finishReason: string | null = null;
  if (chunk.usage) {
    const cachedInputTokens =
      chunk.usage.prompt_tokens_details?.cached_tokens ??
      chunk.usage.prompt_cache_hit_tokens ??
      chunk.usage.cache_read_input_tokens ??
      null;
    events.push({
      type: 'usage',
      inputTokens: chunk.usage.prompt_tokens ?? null,
      outputTokens: chunk.usage.completion_tokens ?? null,
      ...(cachedInputTokens !== null ? { cachedInputTokens } : {}),
    });
  }
  for (const choice of chunk.choices ?? []) {
    const delta = choice.delta;
    const reasoning = delta?.reasoning ?? delta?.reasoning_content;
    if (reasoning) events.push({ type: 'reasoning.delta', text: reasoning });
    if (delta?.content) events.push({ type: 'text.delta', text: delta.content });
    for (const part of delta?.tool_calls ?? []) {
      const index = part.index ?? 0;
      if (!calls.has(index) && calls.size >= MAX_TOOL_CALLS_PER_RESPONSE) {
        throw new LlmProviderError(
          'provider_error',
          'Провайдер вернул слишком много вызовов инструментов за шаг',
        );
      }
      const current = calls.get(index) ?? {
        id: part.id ?? `call_${index}`,
        type: 'function' as const,
        function: { name: '', arguments: '' },
      };
      if (part.id) current.id = part.id;
      if (part.function?.name) {
        current.function.name += part.function.name;
        if (current.function.name.length > MAX_TOOL_NAME_CHARS) {
          throw new LlmProviderError('provider_error', 'Некорректное имя инструмента модели');
        }
      }
      if (part.function?.arguments) {
        current.function.arguments += part.function.arguments;
        if (current.function.arguments.length > MAX_TOOL_ARGS_CHARS) {
          throw new LlmProviderError(
            'provider_error',
            'Аргументы вызова инструмента превысили допустимый размер',
          );
        }
      }
      calls.set(index, current);
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }
  return { events, finishReason };
}

/** Определяет OpenRouter по hostname URL провайдера для безопасной передачи `session_id` в теле. */
export function isOpenRouterBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

/** Поля запроса, которыми модель НЕ управляет: их задаёт движок. */
const RESERVED_REQUEST_KEYS = new Set([
  'model',
  'messages',
  'tools',
  'tool_choice',
  'stream',
  'session_id',
]);

/** `extra` без зарезервированных полей: настройка модели — только параметры. */
export function safeProviderExtra(
  extra: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!extra) return {};
  return Object.fromEntries(
    Object.entries(extra).filter(([key]) => !RESERVED_REQUEST_KEYS.has(key)),
  );
}
