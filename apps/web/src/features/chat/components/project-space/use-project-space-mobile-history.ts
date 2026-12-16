import { useEffect, useRef } from 'react';

import {
  getActiveMobileHistory,
  isResettingMobileStack,
  stripExitGuardFlags,
} from '../../../../app/shell/mobile-history-stack.js';

/** Читает глубину вложенных слоёв `ProjectSpace` из состояния записи истории. */
function drillDepthOf(state: {
  nodusProjectDrill?: boolean;
  nodusProjectDrillDepth?: number;
}): number {
  if (typeof state.nodusProjectDrillDepth === 'number') {
    return Math.max(0, state.nodusProjectDrillDepth);
  }
  return state.nodusProjectDrill ? 1 : 0;
}

/**
 * Многоуровневая привязка внутренних мобильных слоёв `ProjectSpace` (открытое обсуждение
 * карточки «Ленты», тред «Канала», боковая панель «О проекте» / поиск) к системной кнопке
 * «Назад» (#1619):
 * - каждый новый слой (например, обсуждение «Ленты» → поверх него «О проекте») кладёт свою
 *   запись с `nodusProjectDrillDepth: N`;
 * - системное «Назад» закрывает ровно один верхний слой за нажатие, возвращая из панели
 *   обратно в обсуждение, а из обсуждения — в «Ленту» проекта;
 * - программное закрытие кнопкой `←` / `×` откатывает ровно лишние записи истории.
 */
export function useProjectSpaceMobileHistory({
  enabled,
  layerDepth,
  onBackCloseLayer,
}: {
  enabled: boolean;
  layerDepth: number;
  /** Закрывает ровно `steps` верхних активных слоёв проекта за один проход. */
  onBackCloseLayer: (steps: number) => void;
}) {
  const pushedDepthRef = useRef(0);
  const retiringRef = useRef(false);
  const closeRef = useRef(onBackCloseLayer);
  closeRef.current = onBackCloseLayer;

  useEffect(() => {
    if (!enabled) {
      pushedDepthRef.current = 0;
      retiringRef.current = false;
      return;
    }
    const history = getActiveMobileHistory();
    if (!history) return;

    const currentPushed = pushedDepthRef.current;
    if (layerDepth > currentPushed) {
      let depth = currentPushed;
      while (depth < layerDepth) {
        depth += 1;
        const { href, state } = history.location;
        history.push(href, {
          ...stripExitGuardFlags(state),
          nodusProjectDrill: true,
          nodusProjectDrillDepth: depth,
        });
        history.flush();
      }
      pushedDepthRef.current = depth;
      return;
    }

    if (layerDepth < currentPushed) {
      pushedDepthRef.current = layerDepth;
      if (isResettingMobileStack()) return;
      const { state } = history.location;
      const stateDepth = drillDepthOf(state);
      if (!state.nodusOverlay && stateDepth > layerDepth) {
        const delta = stateDepth - layerDepth;
        retiringRef.current = true;
        if (delta === 1 || typeof history.go !== 'function') {
          history.back();
        } else {
          history.go(-delta);
        }
      }
    }
  }, [enabled, layerDepth]);

  useEffect(() => {
    if (!enabled) return;
    const history = getActiveMobileHistory();
    if (!history) return;

    return history.subscribe(({ location, action }) => {
      if (action.type !== 'BACK' && action.type !== 'GO') return;
      if (retiringRef.current) {
        retiringRef.current = false;
        return;
      }
      if (pushedDepthRef.current === 0) return;

      const nextDepth = drillDepthOf(location.state);
      if (nextDepth >= pushedDepthRef.current) return;

      const steps = pushedDepthRef.current - nextDepth;
      pushedDepthRef.current = nextDepth;
      closeRef.current(steps);
    });
  }, [enabled]);
}
