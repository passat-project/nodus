import {
  ASSISTANT_LIMITS,
  MESSAGE_TEXT_MAX_LENGTH,
  type AssistantActionField,
} from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';

import type { AuditRepository } from '../../core/audit/audit.repository.js';
import type { ActionRow, AssistantRepository } from './assistant.repository.js';
import { findAnyTool } from './tools/catalog.js';
import { EXA_FETCH_TOOL_ID } from './tools/definitions/exa.tools.js';
import { extractHttpUrls, normalizeFetchUrl } from './tools/definitions/mcp-schema.helper.js';
import { externalMcpTools } from './tools/definitions/mcp.tools.js';
import { isSensitiveFileTool } from './agent/tool-privacy.policy.js';
import type { McpSettingsService } from './mcp/mcp-settings.service.js';
import type {
  AssistantToolDefinition,
  ToolActionField,
  ToolContext,
} from './tools/tool-definition.js';
import type { ToolExecution, ToolExecutorService } from './tools/tool-executor.service.js';

export { executeActionUndo } from './assistant-actions-undo.helper.js';

/** Потолок краткого результата карточки (как у строки вызова в ленте). */
const RESULT_PREVIEW_CHARS = 600;

/** Потолок предпросмотра поля карточки; длиннее — полный текст в `fullValue` (#1701). */
const ACTION_FIELD_PREVIEW_CHARS = 600;

/** Сборка карточки подтверждения: сбой дочитывания имени не мешает подтверждению. */
export async function buildActionCard(
  tool: AssistantToolDefinition,
  input: Record<string, unknown>,
  ctx: ToolContext,
): Promise<{ summary: string; fields: AssistantActionField[] }> {
  const card = tool.card!;
  let summary: string;
  try {
    summary = await card.summary(input, ctx);
  } catch {
    summary = card.title;
  }
  let fields: ToolActionField[];
  try {
    fields = await card.fields(input, ctx);
  } catch {
    fields = [];
  }
  return {
    summary: clipText(summary, 600),
    fields: fields
      .filter((field) => field.label.trim() && field.value.trim())
      .slice(0, 24)
      .map((field) => {
        const value = clipText(field.value, ACTION_FIELD_PREVIEW_CHARS);
        return {
          label: clipText(field.label, 60),
          value,
          ...(value !== field.value
            ? {
                fullValue: safeSliceUtf16(field.value, MESSAGE_TEXT_MAX_LENGTH),
                // Полную длину храним только когда значение не помещается в потолок fullValue.
                ...(field.value.length > MESSAGE_TEXT_MAX_LENGTH
                  ? { fullLength: field.value.length }
                  : {}),
              }
            : {}),
        };
      }),
  };
}

/** Текст модели при исчерпанном лимите карточек прогона. */
export function tooManyActionsText(): string {
  return `Ошибка (ASSISTANT_TOO_MANY_ACTIONS): за прогон можно предложить не больше ${ASSISTANT_LIMITS.maxActionsPerRun} действий — объясни сотруднику план и попроси уточнить`;
}

/** Текст исхода карточки для модели при байпасе: выполнено или причина отказа. */
export function describeActionOutcome(row: ActionRow): string {
  if (row.state === 'executed') {
    return `Действие выполнено (карточка ${row.id}): ${row.resultPreview ?? row.title}`;
  }
  return `Ошибка (${row.errorCode ?? 'ASSISTANT_ACTION_FAILED'}): ${row.resultPreview ?? 'действие не выполнено'}`;
}

/** Нормализует JSON-аргументы карточки в объект. */
export function asActionInput(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Краткий результат карточки: строки сохраняются до 10 строк / 600 символов. */
export function clipActionPreview(text: string): string {
  const lines = text.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trimEnd());
  const clipped = lines.slice(0, 10).join('\n').trim();
  return clipText(clipped, RESULT_PREVIEW_CHARS);
}

/** Записывает аудит исполнения/ошибки карточки действия (I7, с отметкой viaAi). */
export async function recordActionAudit(
  audit: AuditRepository,
  logger: PinoLogger,
  row: ActionRow,
  ok: boolean,
): Promise<void> {
  await audit
    .append({
      actorId: row.userId,
      action: ok ? 'assistant.action_execute' : 'assistant.action_failed',
      entityType: 'assistant_action',
      entityId: row.id,
      details: {
        viaAi: true,
        toolId: row.toolId,
        automatic: row.automatic,
        runId: row.runId,
        errorCode: row.errorCode,
      },
    })
    .catch((error: unknown) => logger.error({ err: error }, 'Action audit failed'));
}

/** Находит определение инструмента для исполнения карточки (встроенный или целевой MCP-сервер). */
export async function resolveActionTool(
  toolId: string,
  mcp: McpSettingsService | undefined,
  logger: PinoLogger,
  signal?: AbortSignal,
): Promise<AssistantToolDefinition | null> {
  const builtin = findAnyTool(toolId);
  if (builtin) return builtin;
  if (!toolId.startsWith('ext.') || !mcp) return null;
  const targetSlug = toolId.split('.')[1];
  try {
    const servers = await mcp.resolveEnabled();
    const external = await externalMcpTools(
      servers,
      signal,
      targetSlug ? { filterSlug: targetSlug } : undefined,
    );
    return external.tools.find((item) => item.id === toolId) ?? null;
  } catch (error) {
    logger.warn({ err: error, toolId }, 'Failed to resolve external MCP action tool');
    return null;
  }
}

/** Восстанавливает ограничения безопасности (`hasSensitiveRead`, `allowedFetchUrls`) для внешней handler-карточки. */
export async function resolveExternalActionPolicy(
  repo: AssistantRepository,
  row: ActionRow,
  approvedFetchUrl?: string,
): Promise<{ hasSensitiveRead: boolean; allowedFetchUrls?: ReadonlySet<string> }> {
  if (!row.toolId.startsWith('ext.')) return { hasSensitiveRead: false };
  const runRow =
    typeof repo.findRun === 'function' ? await repo.findRun(row.userId, row.runId) : null;
  const sessionId = runRow?.sessionId;
  let hasSensitiveRead = false;
  if (sessionId && typeof repo.listSessionToolIds === 'function') {
    // Fail-closed: при сбое чтения истории сессии считаем, что sensitive-чтение было.
    const pastTools = await repo.listSessionToolIds(sessionId).catch(() => null);
    hasSensitiveRead = pastTools === null ? true : pastTools.some(isSensitiveFileTool);
  }
  if (row.toolId !== EXA_FETCH_TOOL_ID) return { hasSensitiveRead };
  const allowed = new Set<string>();
  if (approvedFetchUrl) {
    const normalized = normalizeFetchUrl(approvedFetchUrl);
    if (normalized) allowed.add(normalized);
  }
  if (sessionId && typeof repo.listSessionUrlSources === 'function') {
    const texts = await repo.listSessionUrlSources(sessionId).catch(() => []);
    for (const text of texts) {
      for (const url of extractHttpUrls(text)) allowed.add(url);
    }
  }
  return { hasSensitiveRead, allowedFetchUrls: allowed };
}

/** Выполняет подтверждённую handler-карточку (внешний MCP / блокнот) с проверкой ограничений сессии. */
export async function executeHandlerCard(input: {
  row: ActionRow;
  tool: AssistantToolDefinition;
  authorization: string;
  signal: AbortSignal;
  excludeConfidential: boolean | undefined;
  approvedFetchUrl: string | undefined;
  repo: AssistantRepository;
  executor: ToolExecutorService;
  memoryPort?: ToolContext['memory'];
}): Promise<ToolExecution> {
  const {
    row,
    tool,
    authorization,
    signal,
    excludeConfidential,
    approvedFetchUrl,
    repo,
    executor,
  } = input;
  const extPolicy = await resolveExternalActionPolicy(repo, row, approvedFetchUrl);
  if (row.toolId.startsWith('ext.') && extPolicy.hasSensitiveRead) {
    return {
      ok: false,
      errorCode: 'ASSISTANT_EXTERNAL_BLOCKED',
      message: 'Внешние инструменты отключены после чтения вложений и закрытых документов',
    };
  }
  const actionCtx: ToolContext = {
    authorization,
    screen: { moduleId: null, cardKind: null, cardId: null },
    signal,
    available: [tool],
    excludeConfidential,
    hasSensitiveRead: () => extPolicy.hasSensitiveRead,
    ...(extPolicy.allowedFetchUrls ? { allowedFetchUrls: extPolicy.allowedFetchUrls } : {}),
    ...(input.memoryPort ? { memory: input.memoryPort } : {}),
  };
  return executor.executeHandlerWrite(tool, row.args, actionCtx);
}

/** Атомарный CAS-захват: proposed/failed → executing; зависший executing — по точному updatedAt. */
export async function claimExecutingAction(
  repo: AssistantRepository,
  row: ActionRow,
  staleMs: number,
): Promise<Date | null> {
  const direct = await repo.claimAction(row.id, ['proposed', 'failed'], 'executing');
  if (direct) return direct;
  if (row.state !== 'executing') return null;
  if (Date.now() - row.updatedAt.getTime() <= staleMs) return null;
  return repo.claimAction(row.id, ['executing'], 'executing', {
    expectedUpdatedAt: row.updatedAt,
  });
}

/** Фиксирует итог выполнения карточки (успех или сбой), пишет аудит и публикует событие. */
export async function finalizeActionOutcome(input: {
  row: ActionRow;
  execution: ToolExecution;
  cas: { expectedState: string; expectedUpdatedAt: Date };
  repo: AssistantRepository;
  audit: AuditRepository;
  logger: PinoLogger;
  publish: (
    runId: string,
    type: 'action.executed' | 'action.failed',
    row: ActionRow,
  ) => Promise<void>;
}): Promise<ActionRow> {
  const { row, execution, cas, repo, audit, logger, publish } = input;
  if (execution.ok) {
    const updated = await repo.finishAction(
      row.id,
      {
        state: 'executed',
        resultData: execution.data ?? null,
        resultPreview: clipActionPreview(execution.text),
        href: execution.entity?.href ?? null,
        hrefLabel: execution.entity?.label ?? null,
        errorCode: null,
        executedAt: new Date(),
      },
      cas,
    );
    if (!updated) return (await repo.findAction(row.userId, row.id)) ?? row;
    await recordActionAudit(audit, logger, updated, true);
    await publish(row.runId, 'action.executed', updated);
    return updated;
  }
  logger.warn(
    { actionId: row.id, toolId: row.toolId, code: execution.errorCode },
    'Assistant action failed',
  );
  const failed = await repo.finishAction(
    row.id,
    {
      state: 'failed',
      resultPreview: clipActionPreview(execution.message),
      errorCode: execution.errorCode,
    },
    cas,
  );
  if (!failed) return (await repo.findAction(row.userId, row.id)) ?? row;
  await recordActionAudit(audit, logger, failed, false);
  await publish(row.runId, 'action.failed', failed);
  return failed;
}

/** Обрезает строку по UTF-16 без разрыва суррогатной пары на конце. */
function safeSliceUtf16(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = limit;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

/** Сокращает строку до заданного лимита с многоточием без разрыва эмодзи. */
function clipText(text: string, limit: number): string {
  return text.length <= limit ? text : `${safeSliceUtf16(text, limit - 1).trimEnd()}…`;
}
