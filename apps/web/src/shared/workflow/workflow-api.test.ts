import { describe, expect, it } from 'vitest';

import { workflowDetailOptions } from './workflow-api.js';

/** Проверка защиты `workflowDetailOptions` от пустого идентификатора маршрута. */
describe('workflowDetailOptions', () => {
  it('отключает запрос при пустом workflowId и включает при непустом', () => {
    expect(workflowDetailOptions('').enabled).toBe(false);
    expect(workflowDetailOptions('wf-1').enabled).toBe(true);
  });
});
