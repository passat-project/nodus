import type { AssistantNote } from '@nodus/contracts';

import type { LlmToolCall } from '../providers/llm-provider.port.js';
import type { AssistantToolDefinition } from '../tools/tool-definition.js';
import { dispatchModelToolCall } from './tool-call-dispatch.js';

/**
 * Промежуточные реплики агента (#1422): текст шага, который закончился
 * вызовами инструментов, — не ответ, а реплика хода работы («Сейчас
 * посмотрю задачи»). Лента показывает её рядом с вызовами и сворачивает
 * вместе с ними; пузырём ответа рисуется только финальный текст.
 */

/** Навигационная директива: кнопка «Открыть» под ответом, не действие хода. */
const OPEN_ENTITY_TOOL_ID = 'ui.open_entity';

/**
 * Шаг только открывает карточку (`ui.open_entity`, в т.ч. через `tools.call`).
 * Модели пишут ответ и ТУТ ЖЕ просят открыть карточку: такой текст — ответ,
 * а не реплика перед работой, поэтому в ход работы он не уходит.
 */
export function isNavigationOnlyStep(
  calls: readonly LlmToolCall[],
  catalog: readonly AssistantToolDefinition[],
  fixedIds: ReadonlySet<string>,
  discoveredIds: ReadonlySet<string>,
): boolean {
  return calls.every(
    (call) =>
      dispatchModelToolCall(call, catalog, fixedIds, discoveredIds).targetToolId ===
      OPEN_ENTITY_TOOL_ID,
  );
}

/**
 * Итоговые реплики сообщения: только сказанное ДО шага, чей текст стал
 * ответом. Ответом может оказаться не последний шаг (правило «самый
 * содержательный блок», agent-runner): тогда его собственная реплика — уже
 * ответ, а короткие служебные фразы после него в ленту не попадают вовсе.
 */
export function finalNotes(notes: readonly AssistantNote[], answerStep: number): AssistantNote[] {
  return notes.filter((note) => note.step < answerStep);
}
