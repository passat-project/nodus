import { ArrowRight, Check, Rocket, Snowflake, Undo2, X, Zap, type LucideIcon } from 'lucide-react';
import {
  isFinalState,
  isReviewState,
  type StageOutcome,
  type TaskSystemState,
} from '@nodus/contracts';

/**
 * Смысловая иконка кнопки маршрута по целевому состоянию и итогу стадии (#378, #438, #1374):
 * единый источник истины для панели карточки, главной кнопки на канбане и меню split-кнопки.
 * Медиа-значки (`Play`, `PauseGlyph`, `Square`) зарезервированы строго за таймером учёта времени.
 */
export function transitionIconFor(
  toStageState: TaskSystemState,
  toStageOutcome?: StageOutcome | null,
): LucideIcon {
  if (toStageState === 'active') return Rocket;
  if (toStageState === 'paused') return Snowflake;
  if (isReviewState(toStageState)) return ArrowRight;
  if (isFinalState(toStageState)) {
    return toStageOutcome === 'success' ? Check : X;
  }
  return Undo2;
}

/** Иконка главной кнопки-действия карточки канбана (#438, #1374). */
export function primaryActionIcon(primary: {
  kind: 'transition' | 'action' | 'press';
  toStageState?: TaskSystemState;
  toStageOutcome?: StageOutcome | null;
}): LucideIcon {
  if (primary.kind === 'action') return Zap;
  if (primary.toStageState) {
    return transitionIconFor(primary.toStageState, primary.toStageOutcome);
  }
  return Rocket;
}
