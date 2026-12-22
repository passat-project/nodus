import type { AssistantToolDefinition, ToolRequest } from './tool-definition.js';
import type { ToolExecution, ToolFailure } from './tool-executor.service.js';

/** Общая проверка аргументов: карточка и вызов валидируются одинаково. */
export function parseToolInput(
  tool: AssistantToolDefinition,
  rawInput: unknown,
): { ok: true; input: Record<string, unknown> } | { ok: false; error: ToolFailure } {
  const parsed = tool.input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || 'аргументы'}: ${issue.message}`)
      .join('; ');
    return {
      ok: false,
      error: {
        ok: false,
        errorCode: 'VALIDATION_FAILED',
        message: `Аргументы инструмента неверны (${issues})`,
      },
    };
  }
  return { ok: true, input: parsed.data as Record<string, unknown> };
}

/** Исход прерванного пользователем вызова инструмента. */
export function aborted(): ToolExecution {
  return { ok: false, errorCode: 'ASSISTANT_TOOL_ABORTED', message: 'Прогон остановлен' };
}

export const abortedExecution = aborted;

/** Сигнал для действий вне прогона: карточку можно исполнить в любой момент. */
export function neverAborted(): AbortSignal {
  return new AbortController().signal;
}

/** Путь + query → URL внутри API (`/api/v1…`): глобальный префикс приложения. */
export function toUrl(request: ToolRequest): string {
  const query = request.query
    ? Object.entries(request.query)
        .filter(([, value]) => value !== undefined && value !== '')
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
        .join('&')
    : '';
  return `/api/v1${request.path}${query ? `?${query}` : ''}`;
}

export const toToolApiUrl = toUrl;

/** Безопасный разбор JSON-тела ответа Fastify inject. */
export function parseBody(raw: string): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export const parseInjectBody = parseBody;
