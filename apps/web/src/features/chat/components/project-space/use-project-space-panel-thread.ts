import { useCallback, useEffect, useState } from 'react';

import { threadWithPanelFits } from '../../../../shared/chat/channel-layout.js';
import { PROJECT_PANEL_W, type ProjectSidePanelView } from './project-side-panel.js';

/**
 * Состояние панели «О проекте» и треда канала пространства проекта (#1842):
 * на десктопе три колонки (лента + тред + панель) живут вместе, только если
 * хосту хватает ширины (`threadWithPanelFits`). Иначе открытие панели закрывает
 * тред, открытие треда мгновенно закрывает панель (`panelInstantClose`), а
 * сужение окна закрывает тред при открытой панели. Мобильный оверлей не
 * подчиняется правилу ширины.
 */
export function useProjectSpacePanelThread({
  hostW,
  isMobile,
}: {
  hostW: number;
  isMobile: boolean;
}) {
  const [channelThreadId, setChannelThreadId] = useState<string | null>(null);
  const [sidePanelOpen, setSidePanelOpen] = useState(false);
  const [sidePanelView, setSidePanelView] = useState<ProjectSidePanelView>('files');
  const [panelInstantClose, setPanelInstantClose] = useState(false);

  useEffect(() => {
    if (isMobile || !channelThreadId || !sidePanelOpen || hostW <= 0) return;
    if (!threadWithPanelFits(hostW, PROJECT_PANEL_W)) setChannelThreadId(null);
  }, [channelThreadId, hostW, isMobile, sidePanelOpen]);

  const handleChannelThreadChange = useCallback(
    (threadId: string | null) => {
      // Панель → тред: если три колонки не помещаются, панель закрывается
      // мгновенно (без drill-кадра), тред открывается плавно (#1842).
      if (
        threadId !== null &&
        !isMobile &&
        sidePanelOpen &&
        hostW > 0 &&
        !threadWithPanelFits(hostW, PROJECT_PANEL_W)
      ) {
        setPanelInstantClose(true);
        setSidePanelOpen(false);
      }
      setChannelThreadId(threadId);
    },
    [hostW, isMobile, sidePanelOpen],
  );

  const toggleSidePanel = useCallback(
    (view: ProjectSidePanelView) => {
      const close =
        sidePanelOpen &&
        (view === 'search' ? sidePanelView === 'search' : sidePanelView !== 'search');
      // Открытие панели поверх треда: если три колонки не помещаются — тред
      // закрывается, панель встаёт на его место (#1842).
      if (
        !close &&
        !isMobile &&
        channelThreadId &&
        hostW > 0 &&
        !threadWithPanelFits(hostW, PROJECT_PANEL_W)
      ) {
        setChannelThreadId(null);
      }
      setPanelInstantClose(false);
      setSidePanelOpen(!close);
      if (!close) setSidePanelView(view);
    },
    [channelThreadId, hostW, isMobile, sidePanelOpen, sidePanelView],
  );

  const closeChannelThread = useCallback(() => setChannelThreadId(null), []);
  const closeSidePanel = useCallback(() => {
    setPanelInstantClose(false);
    setSidePanelOpen(false);
  }, []);

  return {
    channelThreadId,
    handleChannelThreadChange,
    closeChannelThread,
    sidePanelOpen,
    sidePanelView,
    setSidePanelView,
    panelInstantClose,
    toggleSidePanel,
    closeSidePanel,
  };
}
