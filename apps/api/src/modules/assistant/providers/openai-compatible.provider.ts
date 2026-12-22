import type { AssistantModelCatalogItem } from '@nodus/contracts';

import { pinnedFetch, SsrfBlockedError } from '../../../core/http/ssrf-fetch.js';
import { normalizeModelCatalog } from './model-catalog.js';
import {
  LlmProviderError,
  type LlmChatRequest,
  type LlmProvider,
  type LlmStreamEvent,
  type LlmToolCall,
} from './llm-provider.port.js';
import {
  isOpenRouterBaseUrl,
  parseOpenAiChatFrame,
  safeProviderExtra,
} from './openai-compatible.chunk.js';
import { assertAllowedProviderUrl } from './provider-endpoint-guard.js';
import {
  normalizedProviderError,
  readBoundedText,
  redactProviderSecret,
  sanitizeCustomHeaders,
} from './provider-http.helpers.js';
import { SseParser } from './sse-parser.js';

/** Потолки потокового чтения ответов провайдера. */
const MAX_MODELS_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 8 * 1024;
const MAX_STREAM_BYTES = 8 * 1024 * 1024;

/** Настройки подключения — из записи провайдера (ключ в открытом виде). */
export interface OpenAiProviderConfig {
  baseUrl: string;
  authType: 'bearer' | 'x-api-key';
  /** Ключ в открытом виде: живёт только в памяти вызова (не логируется). */
  apiKey: string | null;
  headers: { name: string; value: string }[];
  /** Таймаут одного HTTP-обращения к провайдеру (не прогона целиком). */
  requestTimeoutMs?: number;
  /** Явный список разрешённых локальных хостов (для self-hosted LLM). */
  localAllowlist?: readonly string[];
  /** Переопределение транспорта (используется в unit-тестах). */
  fetchImpl?: typeof fetch;
}

/**
 * Провайдер OpenAI Chat Completions (ADR-0044): native fetch, ручной разбор
 * SSE, накопление tool calls по `index`, usage и таймауты. Один адаптер на
 * OpenCode Go, OpenRouter, OpenAI и локальные Ollama/vLLM — меняется только
 * `baseUrl`, ключ и способ его передачи.
 */
export class OpenAiCompatibleProvider implements LlmProvider {
  constructor(private readonly config: OpenAiProviderConfig) {}

  async *streamChat(request: LlmChatRequest): AsyncIterable<LlmStreamEvent> {
    const isOpenRouter = isOpenRouterBaseUrl(this.config.baseUrl);
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages,
      stream: true,
      ...(request.tools?.length
        ? {
            tools: request.tools,
            tool_choice: request.toolChoice === 'none' ? 'none' : (request.toolChoice ?? 'auto'),
          }
        : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      // OpenRouter sticky routing (#1386): `session_id` в теле (и `x-session-id` в заголовке)
      // привязывает шаги диалога к одной реплике инференса для максимального KV-cache hit rate.
      ...(request.sessionId && isOpenRouter ? { session_id: request.sessionId } : {}),
      // `extra` модели (reasoning, max_completion_tokens…) не может переопределить
      // сам запрос: иначе настройка модели подменила бы диалог или сняла
      // стриминг/инструменты (#891).
      ...safeProviderExtra(request.extra),
    };

    const response = await this.chatRequest(body, request.signal, request.sessionId);
    const parser = new SseParser();
    /** Накопление tool calls по index: стриминг режет аргументы на куски. */
    const calls = new Map<number, LlmToolCall>();
    let finishReason: string | null = null;

    const handle = (frameData: string): LlmStreamEvent[] => {
      const parsed = parseOpenAiChatFrame(frameData, calls, this.config.apiKey);
      if (parsed.finishReason) finishReason = parsed.finishReason;
      return parsed.events;
    };

    const reader = response.body?.getReader();
    if (!reader) throw new LlmProviderError('provider_error', 'Провайдер не вернул поток');
    const decoder = new TextDecoder();
    let completed = false;
    let totalStreamBytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          completed = true;
          break;
        }
        totalStreamBytes += value.byteLength;
        if (totalStreamBytes > MAX_STREAM_BYTES) {
          throw new LlmProviderError(
            'provider_unavailable',
            'Поток ответа провайдера превысил допустимый размер',
          );
        }
        for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
          for (const event of handle(frame.data)) yield event;
        }
      }
      for (const frame of parser.flush()) {
        for (const event of handle(frame.data)) yield event;
      }
    } catch (error) {
      if (error instanceof LlmProviderError) throw error;
      if (request.signal.aborted) throw error;
      if (error instanceof DOMException && error.name === 'TimeoutError') {
        throw new LlmProviderError(
          'provider_unavailable',
          'Провайдер не ответил вовремя',
          undefined,
          {
            cause: error,
          },
        );
      }
      throw error;
    } finally {
      // Потребитель мог прервать чтение (tool_choice/compaction/лимит) до конца
      // потока: отменяем тело ответа, иначе соединение висит до таймаута.
      if (!completed) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }

    // Вызовы отдаются после потока: аргументы собраны целиком.
    for (const call of [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c)) {
      if (call.function.name) yield { type: 'tool_call', call };
    }
    yield { type: 'done', finishReason };
  }

  async listModels(signal?: AbortSignal): Promise<AssistantModelCatalogItem[]> {
    const response = await this.fetchWithTimeout(`${this.config.baseUrl}/models`, {
      method: 'GET',
      signal,
    });
    if (!response.ok) {
      await readBoundedText(response, MAX_ERROR_BODY_BYTES, false).catch(() => '');
      throw normalizedProviderError(response.status);
    }
    const rawText = await readBoundedText(response, MAX_MODELS_RESPONSE_BYTES, true);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new LlmProviderError('provider_error', 'Провайдер вернул некорректный каталог моделей');
    }
    return normalizeModelCatalog(parsed);
  }

  /**
   * Запрос чата с одним ретраем на `stream_options`: старые локальные
   * серверы (Ollama) отвечают 400 на незнакомое поле. Ретрай убирает его —
   * usage тогда придёт только если провайдер шлёт его сам.
   */
  private async chatRequest(
    body: Record<string, unknown>,
    signal: AbortSignal,
    sessionId?: string,
  ): Promise<Response> {
    const extraHeaders = sessionId ? { 'x-session-id': sessionId } : undefined;
    const withUsage = { ...body, stream_options: { include_usage: true } };
    const response = await this.fetchWithTimeout(`${this.config.baseUrl}/chat/completions`, {
      method: 'POST',
      signal,
      body: withUsage,
      extraHeaders,
    });
    if (response.ok) return response;
    const detail = redactProviderSecret(
      await readBoundedText(response, MAX_ERROR_BODY_BYTES, false).catch(() => ''),
      this.config.apiKey,
    );
    if (response.status === 400 && /stream_options|unknown|unsupported/i.test(detail)) {
      const retry = await this.fetchWithTimeout(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        signal,
        body,
        extraHeaders,
      });
      if (retry.ok) return retry;
      await readBoundedText(retry, MAX_ERROR_BODY_BYTES, false).catch(() => '');
      throw normalizedProviderError(retry.status);
    }
    if (
      response.status === 400 &&
      /context.{0,30}(length|window|limit)|maximum context/i.test(detail)
    ) {
      throw new LlmProviderError('provider_error', 'Превышен размер контекста модели', 400);
    }
    throw normalizedProviderError(response.status);
  }

  private async fetchWithTimeout(
    url: string,
    init: {
      method: string;
      body?: Record<string, unknown>;
      signal?: AbortSignal;
      extraHeaders?: Record<string, string>;
    },
  ): Promise<Response> {
    let allowPrivate: boolean;
    try {
      allowPrivate = assertAllowedProviderUrl(
        this.config.baseUrl,
        this.config.localAllowlist,
      ).isLocal;
    } catch (error) {
      throw new LlmProviderError(
        'provider_error',
        error instanceof Error ? error.message : 'Адрес провайдера запрещён политикой безопасности',
      );
    }
    const timeout = AbortSignal.timeout(this.config.requestTimeoutMs ?? 60_000);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    const headers: Record<string, string> = {
      ...sanitizeCustomHeaders(this.config.headers),
      accept: 'application/json',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.extraHeaders ?? {}),
    };
    if (this.config.apiKey) {
      if (this.config.authType === 'x-api-key') headers['x-api-key'] = this.config.apiKey;
      else headers.authorization = `Bearer ${this.config.apiKey}`;
    }
    try {
      const requestInit: RequestInit = {
        method: init.method,
        headers,
        body: init.body ? JSON.stringify(init.body) : undefined,
        signal,
        redirect: 'error',
      };
      if (this.config.fetchImpl) {
        return await this.config.fetchImpl(url, requestInit);
      }
      return await pinnedFetch(url, requestInit, { allowPrivate });
    } catch (error) {
      // Отмена прогона не должна выглядеть как недоступность провайдера.
      if (init.signal?.aborted) throw error;
      const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
      if (error instanceof SsrfBlockedError || cause instanceof SsrfBlockedError) {
        throw new LlmProviderError(
          'provider_error',
          'Адрес провайдера заблокирован политикой сети',
          undefined,
          { cause: error },
        );
      }
      if (error instanceof DOMException && error.name === 'TimeoutError') {
        throw new LlmProviderError(
          'provider_unavailable',
          'Провайдер не ответил вовремя',
          undefined,
          { cause: error },
        );
      }
      // `cause` (ECONNRESET/ENOTFOUND/…) — в лог: без него сокетный сбой
      // неотличим от отказа провайдера и живая диагностика слепа.
      throw new LlmProviderError(
        'provider_unavailable',
        'Не удалось соединиться с провайдером',
        undefined,
        { cause: error },
      );
    }
  }
}
