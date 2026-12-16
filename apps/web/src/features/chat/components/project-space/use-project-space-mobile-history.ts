import { useEffect, useRef } from 'react';

import {
  getActiveMobileHistory,
  isResettingMobileStack,
  stripExitGuardFlags,
} from '../../../../app/shell/mobile-history-stack.js';

/**
 * Привязывает внутренние мобильные слои `ProjectSpace` (открытое обсуждение карточки
 * «Ленты», тред «Канала», боковая панель «О проекте» / поиск) к системной кнопке «Назад» (#1619):
 * - при открытии любого слоя кладёт одну запись `nodusProjectDrill: true` в активную историю;
 * - нажатие «Назад» закрывает внутренний слой, возвращая пользователя в «Ленту» проекта,
 *   а не выкидывая сразу в список проектов;
 * - программное закрытие кнопкой `←` / `×` откатывает запись через `history.back()`.
 */
export function useProjectSpaceMobileHistory({
  enabled,
  hasOpenLayer,
  onBackCloseLayer,
}: {
  enabled: boolean;
  hasOpenLayer: boolean;
  onBackCloseLayer: () => void;
}) {
  const pushedRef = useRef(false);
  const closeRef = useRef(onBackCloseLayer);
  closeRef.current = onBackCloseLayer;

  useEffect(() => {
    if (!enabled) {
      pushedRef.current = false;
      return;
    }
    const history = getActiveMobileHistory();
    if (!history) return;

    if (hasOpenLayer) {
      const { href, state } = history.location;
      if (!state.nodusProjectDrill) {
        pushedRef.current = true;
        history.push(href, {
          ...stripExitGuardFlags(state),
          nodusProjectDrill: true,
        });
        history.flush();
      }
    } else if (pushedRef.current) {
      pushedRef.current = false;
      if (isResettingMobileStack()) return;
      const { state } = history.location;
      if (state.nodusProjectDrill && !state.nodusOverlay) {
        history.back();
      }
    }
  }, [enabled, hasOpenLayer]);

  useEffect(() => {
    if (!enabled) return;
    const history = getActiveMobileHistory();
    if (!history) return;

    return history.subscribe(({ location, action }) => {
      if (action.type !== 'BACK' && action.type !== 'GO') return;
      if (!pushedRef.current) return;
      if (!location.state.nodusProjectDrill) {
        pushedRef.current = false;
        closeRef.current();
      }
    });
  }, [enabled]);
}
