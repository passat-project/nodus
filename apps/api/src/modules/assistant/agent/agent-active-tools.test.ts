import { describe, expect, it } from 'vitest';

import { ALL_TOOLS, hotTools } from '../tools/catalog.js';
import { CALL_TOOL_ID, initialActiveToolIds, SEARCH_TOOL_ID } from './agent-runner.service.js';

/**
 * Стартовый фиксированный набор агента (#1386): read-only горячая полка
 * + `tools.search` + `tools.call`. Оба мета-инструмента не помечены `hot`,
 * но всегда присутствуют в фиксированном `tools[]` для KV-cache.
 */
describe('initialActiveToolIds', () => {
  it('включает tools.search и tools.call, хотя они не на горячей полке', () => {
    expect(hotTools(ALL_TOOLS).some((tool) => tool.id === SEARCH_TOOL_ID)).toBe(false);
    expect(hotTools(ALL_TOOLS).some((tool) => tool.id === CALL_TOOL_ID)).toBe(false);
    const ids = initialActiveToolIds(ALL_TOOLS);
    expect(ids.has(SEARCH_TOOL_ID)).toBe(true);
    expect(ids.has(CALL_TOOL_ID)).toBe(true);
  });

  it('набор покрывает read-only горячую полку и не содержит write-инструментов', () => {
    const hot = hotTools(ALL_TOOLS);
    expect(hot.every((tool) => tool.kind === 'read')).toBe(true);
    const ids = initialActiveToolIds(ALL_TOOLS);
    for (const tool of hot) expect(ids.has(tool.id)).toBe(true);
    expect(ids.size).toBeLessThan(ALL_TOOLS.length);
    expect(ids.size).toBe(hot.length + 2);
  });

  it('каталог без tools.search не получает фантомного id', () => {
    const withoutSearch = ALL_TOOLS.filter((tool) => tool.id !== SEARCH_TOOL_ID);
    expect(initialActiveToolIds(withoutSearch).has(SEARCH_TOOL_ID)).toBe(false);
  });
});
