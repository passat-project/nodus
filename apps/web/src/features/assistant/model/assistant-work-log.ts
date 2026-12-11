import type { AssistantNote, AssistantToolCall } from '@nodus/contracts';

/**
 * Ход работы агента над ответом (#1422): промежуточные реплики и вызовы
 * инструментов в том порядке, в котором они происходили. Пока агент
 * работает, ход виден целиком; после ответа сворачивается в одну строку —
 * в ленте остаются вопрос и ответ (конвенция агентных интерфейсов).
 */

/** Навигационная директива: кнопка «Открыть» под ответом, не строка хода. */
const OPEN_ENTITY_TOOL_ID = 'ui.open_entity';

export type WorkLogItem =
  | { kind: 'note'; key: string; text: string }
  | { kind: 'tools'; key: string; tools: AssistantToolCall[] };

/**
 * Хронология хода: по шагам прогона, внутри шага — реплика, затем вызовы
 * (модель сначала говорит, потом просит действия). Порядок вызовов внутри
 * шага — как пришёл: сервер отдаёт их по номеру, поток — по событиям.
 */
export function buildWorkLog(
  notes: readonly AssistantNote[],
  tools: readonly AssistantToolCall[],
): WorkLogItem[] {
  const rows = tools.filter((tool) => tool.toolId !== OPEN_ENTITY_TOOL_ID);
  const steps = [
    ...new Set([...notes.map((note) => note.step), ...rows.map((tool) => tool.step)]),
  ].sort((a, b) => a - b);
  return steps.flatMap((step) => {
    const items: WorkLogItem[] = notes
      .filter((note) => note.step === step)
      .map((note, index) => ({ kind: 'note', key: `note-${step}-${index}`, text: note.text }));
    const stepTools = rows.filter((tool) => tool.step === step);
    if (stepTools.length > 0) items.push({ kind: 'tools', key: `tools-${step}`, tools: stepTools });
    return items;
  });
}

/** Сколько действий сделал агент: вызовы инструментов без навигации. */
export function workLogActionCount(tools: readonly AssistantToolCall[]): number {
  return tools.filter((tool) => tool.toolId !== OPEN_ENTITY_TOOL_ID).length;
}

/**
 * Длительность работы для свёрнутой строки: «8 с», «1 мин 12 с». Меньше
 * секунды — «1 с»: ноль читался бы как «ничего не делал».
 */
export function formatWorkDuration(
  ms: number,
  units: { seconds: string; minutes: string },
): string {
  const total = Math.max(1, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes === 0) return `${seconds} ${units.seconds}`;
  return seconds === 0
    ? `${minutes} ${units.minutes}`
    : `${minutes} ${units.minutes} ${seconds} ${units.seconds}`;
}
