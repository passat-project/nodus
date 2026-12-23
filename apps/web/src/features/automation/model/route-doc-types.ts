import type { FlowHandleId } from '@nodus/contracts';

/**
 * Выделение холста: статус, кнопка-переход, действие (#633), узел «Создание»
 * или условная ветка старта (#1808 Р10) — то, что открывается правой панелью.
 * Вынесено из стора ради лимита размера файла (I5).
 */
export type SelectionRef = {
  kind: 'stage' | 'transition' | 'action' | 'start' | 'start_branch';
  id: string;
} | null;

/** Соединение точек двух статусов на холсте. */
export interface CanvasConnection {
  source: string;
  target: string;
  sourceHandle?: FlowHandleId;
  targetHandle?: FlowHandleId;
}
