import { useCallback, useLayoutEffect, useState } from 'react';

import type { ProjectSidePanelView } from './project-side-panel.js';

/**
 * Состояние панели «О проекте» и треда канала пространства проекта (#1842):
 * на десктопе три колонки (лента + тред + панель) живут вместе, только если
 * хосту хватает ширины (`threadWithPanelFits`). Иначе открытие панели закрывает
 * тред, открытие треда мгновенно закрывает панель (`panelInstantClose`), а
 * сужение окна закрывает тред при открытой панели. Мобильный оверлей не
 * подчиняется правилу ширины.
 */
export function useProjectSpacePanelThread({
  fitsWithPanel,
  isMobile,
}: {
  /** Хосту хватает ширины на ленту + тред + панель; `null` — ещё не измерен. */
  fitsWithPanel: boolean | null;
  isMobile: boolean;
}) {
  const [channelThreadId, setChannelThreadId] = useState<string | null>(null);
  const [sidePanelOpen, setSidePanelOpen] = useState(false);
  const [sidePanelView, setSidePanelView] = useState<ProjectSidePanelView>('files');
  const [panelInstantClose, setPanelInstantClose] = useState(false);

  // useLayoutEffect — закрыть тред до кадра, не показывая drill-скачок (#1842).
  useLayoutEffect(() => {
    if (isMobile || !channelThreadId || !sidePanelOpen || fitsWithPanel !== false) return;
    setChannelThreadId(null);
  }, [channelThreadId, fitsWithPanel, isMobile, sidePanelOpen]);

  const handleChannelThreadChange = useCallback(
    (threadId: string | null) => {
      // Панель → тред: если три колонки не помещаются, панель закрывается
      // мгновенно (без drill-кадра), тред открывается плавно (#1842).
      if (threadId !== null && !isMobile && sidePanelOpen && fitsWithPanel === false) {
        setPanelInstantClose(true);
        setSidePanelOpen(false);
      }
      setChannelThreadId(threadId);
    },
    [fitsWithPanel, isMobile, sidePanelOpen],
  );

  const toggleSidePanel = useCallback(
    (view: ProjectSidePanelView) => {
      const close =
        sidePanelOpen &&
        (view === 'search' ? sidePanelView === 'search' : sidePanelView !== 'search');
      // Открытие панели поверх треда: если три колонки не помещаются — тред
      // закрывается, панель встаёт на его место (#1842).
      if (!close && !isMobile && channelThreadId && fitsWithPanel === false) {
        setChannelThreadId(null);
      }
      setPanelInstantClose(false);
      setSidePanelOpen(!close);
      if (!close) setSidePanelView(view);
    },
    [channelThreadId, fitsWithPanel, isMobile, sidePanelOpen, sidePanelView],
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
