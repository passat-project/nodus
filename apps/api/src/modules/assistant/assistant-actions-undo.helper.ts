import { ErrorCode, type AssistantAction } from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { ActionRow, AssistantRepository } from './assistant.repository.js';
import { toActionDto } from './assistant.serializers.js';
import { findAnyTool } from './tools/catalog.js';
import type { ToolExecution, ToolExecutorService } from './tools/tool-executor.service.js';

/** Нормализует JSON-аргументы карточки в объект. */
function asActionInput(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Отмена выполненного действия с CAS-захватом `undoing` и recovery зависших попыток. */
export async function executeActionUndo(input: {
  userId: string;
  id: string;
  authorization: string;
  staleMs: number;
  repo: AssistantRepository;
  executor: ToolExecutorService;
  logger: PinoLogger;
  publishUndone: (runId: string, row: ActionRow) => Promise<void>;
}): Promise<AssistantAction> {
  const { userId, id, authorization, staleMs, repo, executor, logger, publishUndone } = input;
  const row = await repo.findAction(userId, id);
  if (!row) throw DomainException.notFound('Действие не найдено');
  if (row.state === 'undone') return toActionDto(row);
  const staleUndoing = row.state === 'undoing' && Date.now() - row.updatedAt.getTime() > staleMs;
  if (row.state !== 'executed' && !staleUndoing) {
    throw new DomainException(ErrorCode.CONFLICT, 'Отменить можно только выполненное действие');
  }
  const tool = findAnyTool(row.toolId);
  const request = tool?.card?.undo?.(asActionInput(row.args), row.resultData);
  if (!tool?.card?.undo || !request) {
    throw new DomainException(ErrorCode.CONFLICT, 'Это действие нельзя отменить');
  }
  const claimStamp =
    row.state === 'executed'
      ? await repo.claimAction(row.id, ['executed'], 'undoing')
      : await repo.claimAction(row.id, ['undoing'], 'undoing', {
          expectedUpdatedAt: row.updatedAt,
        });
  if (!claimStamp) {
    throw new DomainException(ErrorCode.CONFLICT, 'Действие уже изменяется');
  }
  const cas = { expectedState: 'undoing', expectedUpdatedAt: claimStamp };
  let execution: ToolExecution;
  try {
    execution = await executor.executeUndo(request, authorization, `${row.id}:undo`);
  } catch (error) {
    logger.warn({ err: error, actionId: row.id }, 'Assistant action undo threw');
    execution = {
      ok: false,
      errorCode: 'ASSISTANT_TOOL_FAILED',
      message: 'Не удалось отменить действие',
    };
  }
  if (!execution.ok) {
    const failed = await repo.finishAction(
      row.id,
      { state: 'executed', errorCode: execution.errorCode },
      cas,
    );
    if (!failed) {
      const latest = await repo.findAction(userId, id);
      if (latest) return toActionDto(latest);
    }
    return toActionDto(failed ?? row);
  }
  const updated = await repo.finishAction(
    row.id,
    { state: 'undone', undoneAt: new Date(), errorCode: null },
    cas,
  );
  const finalRow = updated ?? (await repo.findAction(userId, id)) ?? row;
  if (updated) {
    await publishUndone(row.runId, updated);
  }
  return toActionDto(finalRow);
}
