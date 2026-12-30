import { Injectable } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyInstance } from 'fastify';
import { errorMessages } from '@nodus/contracts';

import { RequestSecurityContext } from '../../../core/http/request-security-context.js';
import { AI_SEARCH_PRIORITY_HEADER } from '../../../core/ports/ai-search-priority-gate.port.js';
import {
  AI_PRIVACY_INJECT_HEADER,
  AiPrivacyContext,
} from '../../../core/privacy/ai-privacy-context.js';
import { asRecord, finalize, str } from './projections.js';
import {
  ToolExecutionError,
  type AssistantToolDefinition,
  type ToolContext,
  type ToolEntity,
  type ToolRequest,
} from './tool-definition.js';
import {
  aborted,
  abortedExecution,
  neverAborted,
  parseBody,
  parseToolInput,
  toUrl,
} from './tool-executor.helpers.js';

export { parseToolInput };

/** Ошибка вызова (ok: false) — сужение для карточки и исполнителя. */
export type ToolFailure = { ok: false; errorCode: string; message: string };

/** Итог вызова инструмента: успех с компактным текстом или понятная ошибка. */
export type ToolExecution =
  { ok: true; text: string; entity?: ToolEntity; data?: unknown } | ToolFailure;

/** Потолок одного вызова: локальный inject быстрый, зависание — авария. */
const TOOL_TIMEOUT_MS = 20_000;

const UNREADABLE: ToolExecution = {
  ok: false,
  errorCode: 'ASSISTANT_TOOL_INVALID',
  message: 'Инструмент не исполним',
};

/**
 * Исполнитель инструментов (ADR-0043 п. 2): вызов API портала ОТ ИМЕНИ
 * СОТРУДНИКА через Fastify `inject` с его `Authorization`.
 *
 * Почему inject, а не импорт сервисов модулей: проходят те же guard-ы, права,
 * валидация и фильтры видимости, что и из интерфейса (I2/I3/I8); второй
 * бизнес-логики нет, сервисного токена нет. Ошибка API возвращается модели
 * человеческим текстом — она должна объяснить, а не уронить прогон.
 *
 * Запись (Ф2, ADR-0048) исполняется отдельным входом `executeWrite`: вызов
 * из цикла напрямую невозможен (фьюз ниже), карточка подтверждения —
 * единственный путь, `Idempotency-Key` = id карточки.
 */
@Injectable()
export class ToolExecutorService {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  async execute(
    tool: AssistantToolDefinition,
    rawInput: unknown,
    ctx: ToolContext,
  ): Promise<ToolExecution> {
    // Жёсткий фьюз: чтение идёт потоком, запись — только карточкой.
    if (tool.kind !== 'read') {
      return {
        ok: false,
        errorCode: 'ASSISTANT_WRITE_NEEDS_CONFIRMATION',
        message: 'Действие изменяет данные: нужно подтверждение в карточке',
      };
    }
    // «Стоп» мог нажаться до старта вызова: не тратим запрос впустую.
    if (ctx.signal.aborted) return aborted();

    const parsed = parseToolInput(tool, rawInput);
    if (!parsed.ok) return parsed.error;
    const input = parsed.input;

    if (tool.handler) {
      // Сбой внешнего инструмента (MCP-сервер, сеть, отказ сервера) — это
      // ОШИБКА ВЫЗОВА, а не падение прогона: модель должна увидеть причину и
      // пересказать её сотруднику (находка #901).
      let result: Awaited<ReturnType<NonNullable<typeof tool.handler>>>;
      try {
        result = await tool.handler(input, ctx);
      } catch (error) {
        if (ctx.signal.aborted) return aborted();
        if (error instanceof ToolExecutionError) {
          return { ok: false, errorCode: error.errorCode, message: error.message };
        }
        return {
          ok: false,
          errorCode: 'ASSISTANT_TOOL_FAILED',
          message:
            error instanceof Error && error.message ? error.message : 'Действие не выполнено',
        };
      }
      if (ctx.signal.aborted) return aborted();
      return { ok: true, text: finalize(result.text), entity: result.entity };
    }
    if (!tool.api || !tool.build || !tool.project) return UNREADABLE;

    const request = tool.build(input);
    const response = await this.inject(toUrl(request), ctx.authorization, ctx.signal, {
      excludeConfidential: ctx.excludeConfidential,
    });
    if ('error' in response) return response.error;

    const data = parseBody(response.body);
    if (response.status >= 400) return this.errorOf(response.status, data);
    const result = tool.project(data, input);
    return { ok: true, text: finalize(result.text), entity: result.entity, data };
  }

  /**
   * Выполнение записи (ADR-0048): только из карточки действия или байпаса
   * прогона. Права/валидация — те же guard-ы API портала; идемпотентность
   * держит `Idempotency-Key` = id карточки (повторный клик не создаёт дубль).
   */
  async executeWrite(
    tool: AssistantToolDefinition,
    rawInput: unknown,
    authorization: string,
    idempotencyKey: string,
    signal?: AbortSignal,
    excludeConfidential?: boolean,
  ): Promise<ToolExecution> {
    if (tool.kind !== 'write' || !tool.api || !tool.build || !tool.project || !tool.card) {
      return UNREADABLE;
    }
    const parsed = parseToolInput(tool, rawInput);
    if (!parsed.ok) return parsed.error;

    const abort = signal ?? neverAborted();
    const request: ToolRequest = { ...tool.build(parsed.input), method: tool.api.method };
    const response = await this.inject(toUrl(request), authorization, abort, {
      method: request.method ?? 'POST',
      body: request.body,
      idempotencyKey,
      excludeConfidential,
    });
    if ('error' in response) return response.error;
    const steps: unknown[] = [parseBody(response.body)];
    if (response.status >= 400) return this.errorOf(response.status, steps[0]);
    // Цепочка записи (find-or-create → отправка): каждый шаг идемпотентен
    // своим ключом, повтор карточки не создаёт второй чат/сообщение.
    let data = steps[0];
    // Максимум три шага: цепочка записи не должна превращаться в сценарий.
    for (let next = tool.followUp?.(data, parsed.input) ?? null; next;) {
      if (steps.length >= 3) break;
      const followResponse = await this.inject(toUrl(next), authorization, abort, {
        method: next.method ?? 'POST',
        body: next.body,
        idempotencyKey: `${idempotencyKey}:${steps.length + 1}`,
        excludeConfidential,
      });
      if ('error' in followResponse) return followResponse.error;
      const step = parseBody(followResponse.body);
      if (followResponse.status >= 400) return this.errorOf(followResponse.status, step);
      steps.push(step);
      data = step;
      next = tool.followUp?.(data, parsed.input) ?? null;
    }
    const result = tool.project(data, parsed.input, steps);
    return {
      ok: true,
      text: finalize(result.text),
      entity: result.entity,
      // Карточке (и «Отменить») нужны все шаги: чат — первый, сообщение — второй.
      data: steps.length > 1 ? { steps, result: data } : data,
    };
  }

  /**
   * Выполнение подтверждённого действия через `tool.handler` (внешние MCP-инструменты,
   * блокнот памяти или защищённый вызов после чтения внутренних данных).
   */
  async executeHandlerWrite(
    tool: AssistantToolDefinition,
    rawInput: unknown,
    ctx: ToolContext,
  ): Promise<ToolExecution> {
    if (!tool.handler || !tool.card) return UNREADABLE;
    if (ctx.signal.aborted) return aborted();
    const parsed = parseToolInput(tool, rawInput);
    if (!parsed.ok) return parsed.error;
    try {
      const result = await tool.handler(parsed.input, ctx);
      if (ctx.signal.aborted) return aborted();
      return { ok: true, text: finalize(result.text), entity: result.entity };
    } catch (error) {
      if (ctx.signal.aborted) return aborted();
      if (error instanceof ToolExecutionError) {
        return { ok: false, errorCode: error.errorCode, message: error.message };
      }
      return {
        ok: false,
        errorCode: 'ASSISTANT_TOOL_FAILED',
        message: error instanceof Error && error.message ? error.message : 'Действие не выполнено',
      };
    }
  }

  /** Запрос отмены выполненного действия (DELETE созданного): 204 — успех. */
  async executeUndo(
    request: ToolRequest,
    authorization: string,
    idempotencyKey: string,
  ): Promise<ToolExecution> {
    const response = await this.inject(toUrl(request), authorization, neverAborted(), {
      method: request.method ?? 'DELETE',
      body: request.body,
      idempotencyKey,
    });
    if ('error' in response) return response.error;
    if (response.status >= 400) return this.errorOf(response.status, parseBody(response.body));
    return { ok: true, text: 'Созданное удалено' };
  }

  /** GET портала от имени сотрудника — дочитывание имён для карточки. */
  async readJson(
    authorization: string,
    path: string,
    signal: AbortSignal,
    excludeConfidential?: boolean,
  ): Promise<unknown> {
    const response = await this.inject(`/api/v1${path}`, authorization, signal, {
      excludeConfidential,
    });
    if ('error' in response || response.status >= 400) return null;
    return parseBody(response.body);
  }

  /**
   * GET портала от имени сотрудника с сохранением кода ошибки (#1209):
   * позволяет составным read-инструментам (например авто-fallback поиска)
   * безопасно передавать 403/404/таймаут в цикл модели.
   */
  async callGet(
    authorization: string,
    request: ToolRequest,
    signal: AbortSignal,
    excludeConfidential?: boolean,
  ): Promise<{ ok: true; data: unknown } | ToolFailure> {
    const response = await this.inject(toUrl(request), authorization, signal, {
      excludeConfidential,
    });
    if ('error' in response) return response.error as ToolFailure;
    const data = parseBody(response.body);
    if (response.status >= 400) return this.errorOf(response.status, data) as ToolFailure;
    return { ok: true, data };
  }

  /** Запрос через Fastify inject: полный конвейер Nest + guard-ы + контекст приватности. */
  private async inject(
    url: string,
    authorization: string,
    signal: AbortSignal,
    options: {
      method?: string;
      body?: unknown;
      idempotencyKey?: string;
      excludeConfidential?: boolean;
    } = {},
  ): Promise<{ status: number; body: string } | { error: ToolExecution }> {
    const fastify = this.adapterHost.httpAdapter?.getInstance<FastifyInstance>();
    if (!fastify) {
      return {
        error: {
          ok: false,
          errorCode: 'ASSISTANT_TOOL_INVALID',
          message: 'HTTP-конвейер недоступен',
        },
      };
    }
    const excludeConfidential =
      options.excludeConfidential ?? AiPrivacyContext.shouldExcludeConfidential();
    // Одноразовый процессный токен пробрасывает `AiPrivacyContext` через ленивый
    // `light-my-request` в Fastify `onRequest` без возможности подделки снаружи (#2038).
    const privacyToken = AiPrivacyContext.issueInjectToken(excludeConfidential);
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    let settled: { statusCode: number; body: string } | 'timeout' | 'aborted';
    try {
      // Пробрасываем реальный IP клиента в fastify.inject, чтобы при продовом ADMIN_ALLOWED_CIDRS
      // без loopback вызов инструмента ассистента не подменял IP на 127.0.0.1 (#2018).
      const remoteAddress = RequestSecurityContext.current()?.clientIp ?? undefined;
      const call = AiPrivacyContext.run(excludeConfidential, () =>
        fastify.inject({
          method: (options.method ?? 'GET') as 'GET',
          url,
          ...(remoteAddress ? { remoteAddress } : {}),
          headers: {
            authorization,
            accept: 'application/json',
            // Вызовы поиска из ИИ-ассистента идут со средним приоритетом GPU (уступают Ctrl+K, обгоняют фон, #1386).
            [AI_SEARCH_PRIORITY_HEADER]: 'assistant',
            [AI_PRIVACY_INJECT_HEADER]: privacyToken,
            ...(options.idempotencyKey ? { 'idempotency-key': options.idempotencyKey } : {}),
          },
          ...(options.body !== undefined ? { payload: options.body as object } : {}),
          // Отмена прогона рвёт и запрос в API, а не только поток провайдера.
          signal,
        }),
      );
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), TOOL_TIMEOUT_MS);
        timer.unref?.();
      });
      // Отмена — отдельный исход: не «ошибка инструмента», а остановка прогона.
      const abortedPromise = new Promise<'aborted'>((resolve) => {
        if (signal.aborted) {
          resolve('aborted');
          return;
        }
        onAbort = () => resolve('aborted');
        signal.addEventListener('abort', onAbort, { once: true });
      });
      settled = await Promise.race([call.catch(() => 'aborted' as const), timeout, abortedPromise]);
    } finally {
      AiPrivacyContext.revokeInjectToken(privacyToken);
      if (timer) clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
    if (settled === 'timeout') {
      return {
        error: {
          ok: false,
          errorCode: 'ASSISTANT_TOOL_TIMEOUT',
          message: 'Действие не ответило вовремя',
        },
      };
    }
    if (settled === 'aborted' || signal.aborted) return { error: abortedExecution() };
    return { status: settled.statusCode, body: settled.body };
  }

  private errorOf(status: number, data: unknown): ToolExecution {
    const body = asRecord(data);
    const code = str(body?.code) ?? `HTTP_${status}`;
    const human = errorMessages[code as keyof typeof errorMessages];
    const fallback = str(body?.message) ?? 'запрос отклонён';
    return {
      ok: false,
      errorCode: code,
      message:
        status === 403
          ? 'Недостаточно прав для этого действия (портал отклонил запрос)'
          : (human ?? `Ошибка API портала: ${fallback}`),
    };
  }
}
