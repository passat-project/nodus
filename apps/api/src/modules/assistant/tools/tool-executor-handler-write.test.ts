import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  ToolExecutionError,
  type AssistantToolDefinition,
  type ToolContext,
} from './tool-definition.js';
import { ToolExecutorService } from './tool-executor.service.js';

/** Unit-тесты `ToolExecutorService.executeHandlerWrite` (подтверждённые MCP и память). */
describe('ToolExecutorService.executeHandlerWrite', () => {
  const executor = new ToolExecutorService({ httpAdapter: { getInstance: () => null } } as never);
  const baseTool: AssistantToolDefinition = {
    id: 'memory.save',
    title: 'Блокнот: запомнить',
    description: 'Запомнить факт',
    keywords: ['память'],
    module: 'system',
    kind: 'read',
    hot: false,
    input: z.object({ text: z.string().min(1) }),
    card: {
      title: 'Запомнить',
      summary: () => 'Запомнить',
      fields: () => [],
      consequences: 'Сохранится в блокноте',
    },
    handler: vi.fn(async (input) => ({ text: `Сохранено: ${String(input.text)}` })),
  };

  function makeCtx(aborted = false): ToolContext {
    const controller = new AbortController();
    if (aborted) controller.abort();
    return {
      authorization: 'Bearer tok',
      screen: { moduleId: null, cardKind: null, cardId: null },
      signal: controller.signal,
      available: [baseTool],
    };
  }

  it('исполняет валидный handler, обрабатывает ошибки, отмену и отсутствие card/handler', async () => {
    const ok = await executor.executeHandlerWrite(baseTool, { text: 'Факт' }, makeCtx());
    expect(ok).toMatchObject({ ok: true, text: 'Сохранено: Факт' });

    const invalid = await executor.executeHandlerWrite(baseTool, { text: '' }, makeCtx());
    expect(invalid).toMatchObject({ ok: false, errorCode: 'VALIDATION_FAILED' });

    const abortedRes = await executor.executeHandlerWrite(
      baseTool,
      { text: 'Факт' },
      makeCtx(true),
    );
    expect(abortedRes).toMatchObject({ ok: false, errorCode: 'ASSISTANT_TOOL_ABORTED' });

    const domainFail = await executor.executeHandlerWrite(
      {
        ...baseTool,
        handler: async () => {
          throw new ToolExecutionError('CUSTOM_ERR', 'Сбой домена');
        },
      },
      { text: 'Факт' },
      makeCtx(),
    );
    expect(domainFail).toEqual({ ok: false, errorCode: 'CUSTOM_ERR', message: 'Сбой домена' });

    const genericFail = await executor.executeHandlerWrite(
      {
        ...baseTool,
        handler: async () => {
          throw new Error('boom');
        },
      },
      { text: 'Факт' },
      makeCtx(),
    );
    expect(genericFail).toEqual({ ok: false, errorCode: 'ASSISTANT_TOOL_FAILED', message: 'boom' });

    const noCard = await executor.executeHandlerWrite(
      { ...baseTool, card: undefined },
      { text: 'Факт' },
      makeCtx(),
    );
    expect(noCard).toMatchObject({ ok: false, errorCode: 'ASSISTANT_TOOL_INVALID' });
  });
});
