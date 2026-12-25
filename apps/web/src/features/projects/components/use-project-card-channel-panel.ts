import { useCallback, useLayoutEffect, useMemo, useState } from 'react';

import { isSideBySide } from '../../../shared/chat/channel-layout.js';
import type { CardTabsState } from '../../../shared/ui/entity-card/card-tabs-types.js';
import { solveProjectCardWidths } from './project-card-helpers.js';

/**
 * Координация треда канала и панели «О канале» в карточке проекта (#1842):
 * доступная ширина колонки канала считается solver'ом с `panelRequested=true`.
 * Если три колонки не помещаются, открытие панели закрывает тред, открытие
 * треда мгновенно закрывает панель (`panelInstantClose`), сужение окна
 * закрывает тред при открытой панели. Мобильная карточка не подчиняется
 * правилу ширины.
 */
export function useProjectCardChannelPanel({
  rowWidth,
  groups,
  prefWidths,
  panelRequested,
  panelOpen,
  setPanelOpen,
  isMobile,
}: {
  rowWidth: number;
  groups: CardTabsState['groups'];
  prefWidths: readonly number[] | undefined;
  panelRequested: boolean;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  isMobile: boolean;
}) {
  const [channelThreadId, setChannelThreadId] = useState<string | null>(null);
  const [panelInstantClose, setPanelInstantClose] = useState(false);

  const solvedWithPanel = useMemo(
    () =>
      solveProjectCardWidths({
        rowWidth,
        groups,
        prefWidths,
        panelRequested: true,
      }),
    [groups, prefWidths, rowWidth],
  );
  const solved = useMemo(
    () =>
      panelRequested
        ? solvedWithPanel
        : solveProjectCardWidths({
            rowWidth,
            groups,
            prefWidths,
            panelRequested: false,
          }),
    [groups, panelRequested, prefWidths, rowWidth, solvedWithPanel],
  );

  const channelGroupIndex = groups.findIndex((group) => group.tabs.includes('channel'));
  const channelColumnW =
    channelGroupIndex >= 0 ? (solvedWithPanel.groupW[channelGroupIndex] ?? 0) : 0;
  const channelThreadHasRoomWithPanel = isSideBySide(channelColumnW);

  useLayoutEffect(() => {
    if (isMobile || !channelThreadId || !panelRequested || rowWidth <= 0) return;
    if (solved.panelRendered && !channelThreadHasRoomWithPanel) setChannelThreadId(null);
  }, [
    channelThreadHasRoomWithPanel,
    channelThreadId,
    isMobile,
    panelRequested,
    rowWidth,
    solved.panelRendered,
  ]);

  const handleChannelThreadChange = useCallback(
    (threadId: string | null) => {
      // Панель → тред: если вместе не помещаются — панель закрывается мгновенно
      // (без промежуточного drill-кадра), тред открывается плавно (#1842).
      if (
        threadId !== null &&
        !isMobile &&
        panelRequested &&
        solved.panelRendered &&
        !channelThreadHasRoomWithPanel
      ) {
        setPanelOpen(false);
        setPanelInstantClose(true);
      }
      setChannelThreadId(threadId);
    },
    [channelThreadHasRoomWithPanel, isMobile, panelRequested, setPanelOpen, solved.panelRendered],
  );

  const toggleCardPanel = useCallback(() => {
    const next = !panelOpen;
    if (next) {
      // Открытие панели поверх треда: закрываем тред, если три колонки не помещаются.
      if (
        !isMobile &&
        rowWidth > 0 &&
        channelThreadId &&
        solvedWithPanel.panelRendered &&
        !channelThreadHasRoomWithPanel
      ) {
        setChannelThreadId(null);
      }
      setPanelInstantClose(false);
    } else {
      setPanelInstantClose(false);
    }
    setPanelOpen(next);
  }, [
    channelThreadHasRoomWithPanel,
    channelThreadId,
    isMobile,
    panelOpen,
    rowWidth,
    setPanelOpen,
    solvedWithPanel.panelRendered,
  ]);

  /** Возвращает плавную анимацию панели после мгновенного закрытия тредом. */
  const clearInstantClose = useCallback(() => setPanelInstantClose(false), []);

  return {
    solved,
    channelThreadId,
    panelInstantClose,
    clearInstantClose,
    handleChannelThreadChange,
    toggleCardPanel,
  };
}
