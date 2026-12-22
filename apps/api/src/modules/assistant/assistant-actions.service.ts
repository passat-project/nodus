import { Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { ASSISTANT_LIMITS, ErrorCode, type AssistantAction } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { AuditRepository } from '../../core/audit/audit.repository.js';
import {
  buildActionCard,
  claimExecutingAction,
  describeActionOutcome,
  executeActionUndo,
  executeHandlerCard,
  finalizeActionOutcome,
  resolveActionTool,
  tooManyActionsText,
} from './assistant-actions.helpers.js';
import { AssistantMemoryService } from './assistant-memory.service.js';
import { AssistantRepository, type ActionRow } from './assistant.repository.js';
import { toActionDto } from './assistant.serializers.js';
import { McpSettingsService } from './mcp/mcp-settings.service.js';
import { AiSettingsService } from './providers/ai-settings.service.js';
import { RunBusService } from './run-bus.service.js';
import { EXA_FETCH_TOOL_ID } from './tools/definitions/exa.tools.js';
import { normalizeFetchUrl } from './tools/definitions/mcp-schema.helper.js';
import {
  ToolExecutorService,
  parseToolInput,
  type ToolExecution,
} from './tools/tool-executor.service.js';
import type { AssistantToolDefinition, ToolContext } from './tools/tool-definition.js';

/** Сколько «выполняется» до признания захвата зависшим (перезапуск API). */
const STALE_EXECUTING_MS = 60_000;
/** Таймаут HTTP-исполнения карточки действия (строго меньше `STALE_EXECUTING_MS`). */
const ACTION_EXECUTION_TIMEOUT_MS = 45_000;
/** Потолок кэша проверенных URL для карточек `ext.exa.web_fetch_exa`. */
const MAX_APPROVED_FETCH_URLS = 500;

/** Предложение действия из прогона: всё, что нужно карточке. */
export interface ActionProposal {
  runId: string;
  sessionId: string;
  messageId: string | null;
  userId: string;
  tool: AssistantToolDefinition;
  rawInput: unknown;
  /** Байпас прогона: карточка сразу исполняется (ADR-0048). */
  automatic: boolean;
  authorization: string;
  /** Контекст инструмента (экран, отмена, чтение имён для полей). */
  ctx: ToolContext;
}

/**
 * Карточки действий (Ф2, ADR-0048): единственный путь записи в портал.
 *
 * `propose` вызывается агентомным циклом на `kind: write` — он НЕ пишет в
 * портал, а создаёт карточку. Запись выполняет `execute` (кнопка
 * «Выполнить») либо сам цикл при байпасе (`automatic`), и всегда от имени
 * сотрудника: тот же `Authorization`, те же guard-ы, `Idempotency-Key` =
 * id карточки (повторный клик не создаёт дубль).
 */
@Injectable()
export class AssistantActionsService {
  /** Проверенные на этапе `propose` URL для карточек `ext.exa.web_fetch_exa` (actionId → normalized URL). */
  private readonly approvedFetchUrls = new Map<string, string>();

  constructor(
    private readonly repo: AssistantRepository,
    private readonly executor: ToolExecutorService,
    private readonly bus: RunBusService,
    private readonly audit: AuditRepository,
    private readonly logger: PinoLogger,
    @Optional() private readonly mcp?: McpSettingsService,
    @Optional() private readonly memory?: AssistantMemoryService,
    @Optional() private readonly aiSettings?: AiSettingsService,
  ) {
    this.logger.setContext(AssistantActionsService.name);
  }

  /** Создать карточку (и при байпасе — сразу выполнить). Текст — для модели. */
  async propose(proposal: ActionProposal): Promise<{ text: string; action: ActionRow | null }> {
    const { tool, ctx } = proposal;
    if (!tool.card) {
      return {
        text: 'Ошибка (ASSISTANT_TOOL_INVALID): инструмент не поддерживает карточку подтверждения',
        action: null,
      };
    }
    if (ctx.signal.aborted) {
      return { text: 'Ошибка (ASSISTANT_TOOL_ABORTED): прогон остановлен', action: null };
    }
    // Быстрая проверка до чтения имён/сборки карточки; окончательную держит
    // атомарная вставка ниже (параллельные write-вызовы шага).
    const count = await this.repo.countRunActions(proposal.runId);
    if (count >= ASSISTANT_LIMITS.maxActionsPerRun) {
      return { text: tooManyActionsText(), action: null };
    }
    const parsed = parseToolInput(tool, proposal.rawInput);
    if (!parsed.ok) {
      return {
        text: `Ошибка (${parsed.error.errorCode}): ${parsed.error.message}`,
        action: null,
      };
    }
    // Защита в глубину: карточка `ext.exa.web_fetch_exa` создаётся только для URL из белого списка.
    let approvedFetchUrl: string | undefined;
    if (tool.id === EXA_FETCH_TOOL_ID) {
      const rawUrl = parsed.input.url;
      const normalized = typeof rawUrl === 'string' ? normalizeFetchUrl(rawUrl) : null;
      if (!normalized || !ctx.allowedFetchUrls || !ctx.allowedFetchUrls.has(normalized)) {
        return {
          text: 'Ошибка (ASSISTANT_FETCH_URL_NOT_ALLOWED): Можно открывать только адреса из результатов поиска или сообщения сотрудника',
          action: null,
        };
      }
      approvedFetchUrl = normalized;
    }

    // Карточка собирается из человеческих значений: имена по id дочитываются
    // от имени сотрудника; недоступное имя не валит карточку (id как есть).
    const { summary, fields } = await buildActionCard(tool, parsed.input, ctx);
    if (ctx.signal.aborted) {
      return { text: 'Ошибка (ASSISTANT_TOOL_ABORTED): прогон остановлен', action: null };
    }
    // Байпас исполняет только обратимые внутренние действия портала. Необратимые,
    // внешние MCP и переведённые на подтверждение read-инструменты всегда ждут человека.
    const automatic =
      proposal.automatic &&
      tool.kind === 'write' &&
      tool.effect !== 'irreversible' &&
      tool.effect !== 'external' &&
      !tool.id.startsWith('ext.') &&
      !tool.id.startsWith('memory.');
    const row = await this.repo.createActionWithinLimit(
      {
        runId: proposal.runId,
        messageId: proposal.messageId,
        userId: proposal.userId,
        toolId: tool.id,
        title: tool.card.title,
        summary,
        fields,
        consequences: tool.card.consequences,
        undoable: Boolean(tool.card.undo),
        automatic,
        args: parsed.input,
      },
      ASSISTANT_LIMITS.maxActionsPerRun,
    );
    if (!row) return { text: tooManyActionsText(), action: null };
    if (approvedFetchUrl) {
      if (this.approvedFetchUrls.size >= MAX_APPROVED_FETCH_URLS) {
        const oldestKey = this.approvedFetchUrls.keys().next().value;
        if (oldestKey) this.approvedFetchUrls.delete(oldestKey);
      }
      this.approvedFetchUrls.set(row.id, approvedFetchUrl);
    }
    // Пачка (#916): карточки одного хода решаются вместе, продолжение —
    // после всех. Байпас в пачку не входит: действия уже выполнены.
    if (!automatic && proposal.messageId) {
      await this.repo.ensureActionBatch({
        messageId: proposal.messageId,
        sessionId: proposal.sessionId,
        runId: proposal.runId,
        userId: proposal.userId,
      });
    }
    await this.publish(proposal.runId, 'action.proposed', row);

    if (!automatic) {
      const note = proposal.automatic
        ? tool.effect === 'irreversible'
          ? ' Действие необратимо (байпас отключён) — подтвердите карточку вручную.'
          : ' Для этого действия автоматическое исполнение отключено — подтвердите карточку вручную.'
        : '';
      // Эхо реальных полей карточки (#1386, dogfood): модель видит ровно то, что
      // увидит сотрудник в карточке подтверждения, без расхождений и домыслов.
      const fieldsEcho =
        fields.length > 0
          ? `\nПоля карточки: ${fields.map((field) => `${field.label}: ${field.value}`).join('; ')}.`
          : '';
      return {
        text: `Действие подготовлено и ждёт подтверждения сотрудника: ${summary}.${fieldsEcho}${note} Карточка уже в ленте — не вызывай инструмент повторно и не утверждай, что действие выполнено.`,
        action: row,
      };
    }
    if (ctx.signal.aborted) {
      return { text: 'Ошибка (ASSISTANT_TOOL_ABORTED): прогон остановлен', action: row };
    }
    const done = await this.run(row, proposal.authorization, {
      signal: ctx.signal,
      tool,
      excludeConfidential: ctx.excludeConfidential,
    });
    return { text: describeActionOutcome(done), action: done };
  }

  /** Подтверждение сотрудника: выполнить карточку (чужая — 404). */
  async execute(userId: string, id: string, authorization: string): Promise<AssistantAction> {
    const row = await this.repo.findAction(userId, id);
    if (!row) throw DomainException.notFound('Действие не найдено');
    return toActionDto(await this.run(row, authorization));
  }

  /** Отказ сотрудника: карточка закрывается, записей в портале нет. */
  async cancel(userId: string, id: string): Promise<AssistantAction> {
    const row = await this.repo.findAction(userId, id);
    if (!row) throw DomainException.notFound('Действие не найдено');
    if (row.state === 'cancelled') return toActionDto(row);
    if (row.state !== 'proposed' && row.state !== 'failed') {
      throw new DomainException(ErrorCode.CONFLICT, 'Действие уже выполнено или отменено');
    }
    const claimed = await this.repo.claimAction(id, ['proposed', 'failed'], 'cancelled');
    if (!claimed) throw new DomainException(ErrorCode.CONFLICT, 'Действие уже изменено');
    const updated = (await this.repo.findAction(userId, id)) ?? row;
    await this.publish(row.runId, 'action.cancelled', updated);
    return toActionDto(updated);
  }

  /** Отмена выполненного (где API позволяет): удаляем созданное с CAS-защитой. */
  undo(userId: string, id: string, authorization: string): Promise<AssistantAction> {
    return executeActionUndo({
      userId,
      id,
      authorization,
      staleMs: STALE_EXECUTING_MS,
      repo: this.repo,
      executor: this.executor,
      logger: this.logger,
      publishUndone: (runId, row) => this.publish(runId, 'action.undone', row),
    });
  }

  /** Исполнение карточки: CAS-захват состояния → API/handler → фиксация и событие. */
  private async run(
    row: ActionRow,
    authorization: string,
    options?: {
      signal?: AbortSignal;
      tool?: AssistantToolDefinition;
      excludeConfidential?: boolean;
    },
  ): Promise<ActionRow> {
    if (row.state === 'executed' || row.state === 'undone' || row.state === 'cancelled') {
      return row;
    }
    const claimStamp = await claimExecutingAction(this.repo, row, STALE_EXECUTING_MS);
    if (!claimStamp) {
      const current = await this.repo.findAction(row.userId, row.id);
      if (
        current &&
        (current.state === 'executed' ||
          current.state === 'undone' ||
          current.state === 'cancelled')
      ) {
        return current;
      }
      throw new DomainException(ErrorCode.CONFLICT, 'Действие уже выполняется');
    }

    const cas = { expectedState: 'executing', expectedUpdatedAt: claimStamp };
    const effectiveSignal = options?.signal ?? AbortSignal.timeout(ACTION_EXECUTION_TIMEOUT_MS);
    // При ручном подтверждении вычисляем политику приватности из текущего провайдера (fail-closed для облака).
    const excludeConfidential =
      options?.excludeConfidential ??
      (this.aiSettings
        ? await this.aiSettings
            .resolveForRun()
            .then((resolved) => !resolved.isLocal)
            .catch(() => true)
        : undefined);
    const tool =
      options?.tool ??
      (await resolveActionTool(row.toolId, this.mcp, this.logger, effectiveSignal));
    let execution: ToolExecution;
    try {
      if (tool && tool.kind === 'write' && tool.api && tool.build && tool.project) {
        execution = await this.executor.executeWrite(
          tool,
          row.args,
          authorization,
          row.id,
          effectiveSignal,
          excludeConfidential,
        );
      } else if (tool && tool.handler && tool.card) {
        execution = await executeHandlerCard({
          row,
          tool,
          authorization,
          signal: effectiveSignal,
          excludeConfidential,
          approvedFetchUrl: this.approvedFetchUrls.get(row.id),
          repo: this.repo,
          executor: this.executor,
          memoryPort: this.memory?.port(row.userId, row.runId),
        });
      } else {
        execution = {
          ok: false as const,
          errorCode: 'ASSISTANT_TOOL_INVALID',
          message: 'Действие недоступно',
        };
      }
    } catch (error) {
      this.logger.warn({ err: error, actionId: row.id, toolId: row.toolId }, 'Action run threw');
      execution = {
        ok: false,
        errorCode: 'ASSISTANT_TOOL_FAILED',
        message: 'Не удалось выполнить действие',
      };
    } finally {
      this.approvedFetchUrls.delete(row.id);
    }

    return finalizeActionOutcome({
      row,
      execution,
      cas,
      repo: this.repo,
      audit: this.audit,
      logger: this.logger,
      publish: (runId, type, updatedRow) => this.publish(runId, type, updatedRow),
    });
  }

  private async publish(
    runId: string,
    type:
      | 'action.proposed'
      | 'action.executed'
      | 'action.cancelled'
      | 'action.failed'
      | 'action.undone',
    row: ActionRow,
  ): Promise<void> {
    await this.bus.publish(runId, type, { action: toActionDto(row) } as Record<string, unknown>);
  }
}
