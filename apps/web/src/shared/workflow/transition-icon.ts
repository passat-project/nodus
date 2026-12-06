import { Check, Play, Send, Undo2, X, Zap, type LucideIcon } from 'lucide-react';
import {
  isFinalState,
  isReviewState,
  type StageOutcome,
  type TaskSystemState,
} from '@nodus/contracts';

import { PauseGlyph } from '../ui/pause-glyph.js';

/**
 * Смысловая иконка кнопки маршрута по целевому состоянию и итогу стадии (#378, #438):
 * единый источник истины для панели карточки, главной кнопки на канбане и меню split-кнопки.
 */
export function transitionIconFor(
  toStageState: TaskSystemState,
  toStageOutcome?: StageOutcome | null,
): LucideIcon | typeof PauseGlyph {
  if (toStageState === 'active') return Play;
  if (toStageState === 'paused') return PauseGlyph;
  if (isReviewState(toStageState)) return Send;
  if (isFinalState(toStageState)) {
    return toStageOutcome === 'success' ? Check : X;
  }
  return Undo2;
}

/** Иконка главной кнопки-действия карточки канбана (#438). */
export function primaryActionIcon(primary: {
  kind: 'transition' | 'action' | 'press';
  toStageState?: TaskSystemState;
  toStageOutcome?: StageOutcome | null;
}): LucideIcon | typeof PauseGlyph {
  if (primary.kind === 'action') return Zap;
  if (primary.toStageState) {
    return transitionIconFor(primary.toStageState, primary.toStageOutcome);
  }
  return Play;
}
