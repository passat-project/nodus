import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ui, type ProjectFeedCard } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  isSideBySide,
  MIN_THREAD_W,
  THREAD_DEFAULT_W,
  THREAD_MAX_W,
  threadMaxW,
  threadWidth,
} from '../../../../shared/chat/channel-layout.js';
import { hasOpenPopperLayer } from '../../../../shared/lib/overlay-layers.js';
import { SurfaceVisibilityProvider } from '../../../../shared/lib/surface-visibility.js';
import {
  DRAWER_WIDTH_TRANSITION,
  usePresenceValue,
} from '../../../../shared/ui/panel/drawer-motion.js';
import { usePaneWidth } from '../../../../shared/ui/use-pane-width.js';
import { ProjectDiscussionBody } from './project-discussion-body.js';

/**
 * Сплит «Лента» + выдвижная панель `ОБСУЖДЕНИЕ` (механика `ChannelView`:
 * полоса вкладок `header` сжимается вместе с лентой, чтобы шапка `h-10` панели
 * стояла на одной горизонтальной линии с `CardTabStrip`; ручка `w-3` справа
 * #1366, гейт `measured` #1367, `containerMoving` #65, `drill` < 640px, `Escape`).
 */
export function ProjectDiscussionSplit({
  projectId,
  activeCard,
  onClose,
  header,
  children,
}: {
  projectId: string;
  activeCard: ProjectFeedCard | null;
  onClose: () => void;
  /** Верхняя полоса вкладок (`CardTabStrip h-10`) внутри левой колонки. */
  header?: ReactNode;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const [containerW, setContainerW] = useState(0);
  const [measured, setMeasured] = useState(false);
  const [containerMoving, setContainerMoving] = useState(false);
  const settleTimer = useRef(0);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onResize = () => {
      setContainerW(el.clientWidth);
      setMeasured(true);
      setContainerMoving(true);
      window.clearTimeout(settleTimer.current);
      settleTimer.current = window.setTimeout(() => setContainerMoving(false), 150);
    };
    onResize();
    const ro = new ResizeObserver(onResize);
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.clearTimeout(settleTimer.current);
    };
  }, []);

  const maxW = containerW ? threadMaxW(containerW) : THREAD_MAX_W;
  const { width, onDividerDown, dragging } = usePaneWidth({
    storeKey: 'nodus-thread-w-v2',
    defaultW: THREAD_DEFAULT_W,
    minW: MIN_THREAD_W,
    maxW,
    paneRef,
  });

  const open = activeCard !== null;
  const side = open && isSideBySide(containerW);
  const effW = threadWidth(width, containerW || THREAD_MAX_W);
  const shownCard = usePresenceValue(side ? activeCard : null);

  useEffect(() => {
    if (!activeCard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || hasOpenPopperLayer()) return;
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs.length > 0) {
        const top = dialogs[dialogs.length - 1];
        const mine = containerRef.current?.closest('[role="dialog"]') ?? null;
        if (top !== mine) return;
      }
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [activeCard, onClose]);

  const drillOpen = open && measured && !side;

  return (
    <div ref={containerRef} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', drillOpen && 'hidden')}>
        {header}
        {/* При узком экране drillOpen прячет левую ленту через display:none — гасим её видимость (#1516). */}
        <SurfaceVisibilityProvider visible={!drillOpen}>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
        </SurfaceVisibilityProvider>
      </div>

      {drillOpen && activeCard ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {header}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <ProjectDiscussionBody
              projectId={projectId}
              card={activeCard}
              drill
              onClose={onClose}
            />
          </div>
        </div>
      ) : null}

      <div
        className={cn('relative w-px shrink-0 bg-border transition-opacity', !side && 'opacity-0')}
      >
        {side ? (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={ui.common.resizePanel}
            title={ui.common.resizePanel}
            onPointerDown={onDividerDown}
            className="absolute inset-y-0 left-0 z-10 w-3 cursor-col-resize"
          />
        ) : null}
      </div>

      <div
        ref={paneRef}
        aria-hidden={!side}
        inert={!side}
        style={{ width: side ? effW : 0 }}
        className={cn(
          'relative flex h-full shrink-0 overflow-hidden',
          !dragging && !containerMoving && DRAWER_WIDTH_TRANSITION,
        )}
      >
        {measured && shownCard ? (
          <SurfaceVisibilityProvider visible={side}>
            <div
              style={{ width: dragging ? '100%' : effW }}
              className="flex h-full shrink-0 flex-col"
            >
              <ProjectDiscussionBody
                projectId={projectId}
                card={shownCard}
                drill={false}
                onClose={onClose}
              />
            </div>
          </SurfaceVisibilityProvider>
        ) : null}
      </div>
    </div>
  );
}
