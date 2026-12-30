import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ALL_TOOLS, hotTools } from '../tools/catalog.js';
import { defineTool } from '../tools/tool-definition.js';
import {
  CALL_TOOL_ID,
  SEARCH_TOOL_ID,
  continuationPrompt,
  fixedCoreTools,
  initialActiveToolIds,
  landingPrompt,
} from './run-routing.js';
import { resolveStepLandingReason } from './agent-runner.utils.js';

/**
 * Фиксированное read-only/search ядро прогона (#1386) и служебный промпт продолжения (#916).
 */
describe('fixedCoreTools / initialActiveToolIds (#1386)', () => {
  it('включает только read-only горячую полку + tools.search + tools.call без write-инструментов', () => {
    const core = fixedCoreTools(ALL_TOOLS);
    const ids = core.map((tool) => tool.id);
    expect(ids).toContain(SEARCH_TOOL_ID);
    expect(ids).toContain(CALL_TOOL_ID);
    expect(core.every((tool) => tool.kind === 'read')).toBe(true);
    expect(ids.length).toBe(hotTools(ALL_TOOLS).length + 2);
    expect(initialActiveToolIds(ALL_TOOLS).size).toBe(core.length);
  });

  it('детерминированно сортирует внешние MCP-инструменты по id для стабильности KV-cache префикса', () => {
    const extZ = defineTool({
      id: 'ext.z.tool',
      title: 'Z',
      description: 'Z tool',
      keywords: ['z'],
      module: 'ext',
      kind: 'read',
      hot: true,
      input: z.object({}),
      handler: () => ({ text: 'ok' }),
    });
    const extA = defineTool({
      id: 'ext.a.tool',
      title: 'A',
      description: 'A tool',
      keywords: ['a'],
      module: 'ext',
      kind: 'read',
      hot: true,
      input: z.object({}),
      handler: () => ({ text: 'ok' }),
    });
    const order1 = fixedCoreTools([...ALL_TOOLS, extZ, extA]).map((tool) => tool.id);
    const order2 = fixedCoreTools([...ALL_TOOLS, extA, extZ]).map((tool) => tool.id);
    expect(order1).toEqual(order2);
    expect(order1.slice(-2)).toEqual(['ext.a.tool', 'ext.z.tool']);
  });

  it('continuationPrompt упоминает ожидающие карточки только когда они есть', () => {
    const base = continuationPrompt({ ofMessageId: 'm-1', pendingCards: 0 });
    expect(base).toContain('Подведи короткий итог');
    expect(base).not.toContain('ждут решения');
    expect(continuationPrompt({ ofMessageId: 'm-1', pendingCards: 2 })).toContain('Ещё 2 карточек');
  });

  it('resolveStepLandingReason и landingPrompt отрабатывают все ветки стоп-крана (#1855)', () => {
    const base = {
      authExpired: false,
      shouldStopForLoop: false,
      inputTokens: 10_000,
      step: 1,
      nowMs: 1_000,
      softDeadlineMs: 10_000,
    };
    expect(resolveStepLandingReason(base)).toBeNull();
    expect(resolveStepLandingReason({ ...base, authExpired: true })).toBe('auth_expired');
    expect(resolveStepLandingReason({ ...base, shouldStopForLoop: true })).toBe('loop');
    expect(resolveStepLandingReason({ ...base, inputTokens: 400_000 })).toBe('token_budget');
    expect(resolveStepLandingReason({ ...base, step: 999 })).toBe('max_steps');
    expect(resolveStepLandingReason({ ...base, nowMs: 10_000 })).toBe('time_budget');

    const prevEnv = process.env.ASSISTANT_MAX_INPUT_TOKENS_PER_RUN;
    try {
      process.env.ASSISTANT_MAX_INPUT_TOKENS_PER_RUN = '60000';
      expect(resolveStepLandingReason({ ...base, inputTokens: 60_000 })).toBe('token_budget');
      expect(resolveStepLandingReason({ ...base, inputTokens: 59_999 })).toBeNull();
    } finally {
      if (prevEnv === undefined) delete process.env.ASSISTANT_MAX_INPUT_TOKENS_PER_RUN;
      else process.env.ASSISTANT_MAX_INPUT_TOKENS_PER_RUN = prevEnv;
    }

    expect(landingPrompt('auth_expired')).toContain('сессия');
    expect(landingPrompt('token_budget')).toContain('бюджет объёма анализа');
    expect(landingPrompt('loop')).toContain('Повторные однотипные вызовы');
  });
});
