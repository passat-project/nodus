import { useMemo, useState } from 'react';
import { ui, type LetterBox } from '@nodus/contracts';

import { useLetterCounters } from '../../../shared/api/letters-counters.js';
import {
  MobileTabPager,
  type MobileTabItem,
} from '../../../shared/ui/entity-card/mobile-tab-pager.js';
import { LettersTable } from './letters-table.js';

export interface MobileLettersPagerProps {
  /** Текущий активный ящик корреспонденции. */
  activeBox: LetterBox;
  /** Доступна ли вкладка «Новые» (право `correspondence.register`). */
  canRegister: boolean;
  /** Синхронизация выбранного ящика с URL `?tab=`. */
  onBoxChange: (box: LetterBox) => void;
}

/**
 * Мобильный бесшовный пейджер разделов «Корреспонденции» (`< 768px`, #1283):
 * - перелистывание Новые ↔ Входящие ↔ Исходящие работает через тот же 60fps
 *   `MobileTabPager`, что в карточках задач и проектов (две панели рядом, `--swipe-scrim`,
 *   скелетоны на первичной загрузке и сохранённый скролл в посещённых ящиках);
 * - плавающая кнопка «Фильтры» и кнопка создания `+` (FAB) порталятся в неподвижный
 *   слой `overlayHost` поверх пейджера, поэтому при свайпе они не двигаются и не мерцают.
 */
export function MobileLettersPager({
  activeBox,
  canRegister,
  onBoxChange,
}: MobileLettersPagerProps) {
  const { data: counters } = useLetterCounters();
  const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null);

  const tabs = useMemo<MobileTabItem[]>(() => {
    const list: MobileTabItem[] = [];
    if (canRegister) {
      list.push({
        id: 'new',
        label: ui.letters.tabs.new,
        unread: counters?.newBuckets,
      });
    }
    list.push(
      { id: 'incoming', label: ui.letters.tabs.incoming, unread: counters?.incomingBuckets },
      { id: 'outgoing', label: ui.letters.tabs.outgoing, unread: counters?.outgoingBuckets },
    );
    return list;
  }, [canRegister, counters?.newBuckets, counters?.incomingBuckets, counters?.outgoingBuckets]);

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <MobileTabPager
        label={ui.nav.letters}
        tabs={tabs}
        activeId={activeBox}
        onTabChange={(tabId) => {
          if (tabId === 'new' || tabId === 'incoming' || tabId === 'outgoing') {
            onBoxChange(tabId);
          }
        }}
        renderPanel={(tabId) => (
          <LettersTable
            box={tabId as LetterBox}
            isActiveTab={tabId === activeBox}
            mobileOverlayHost={overlayHost}
          />
        )}
      />
      {/* Неподвижный слой для кнопки «Фильтры» и FAB `+` поверх трансформируемых панелей */}
      <div
        ref={setOverlayHost}
        data-letters-overlay=""
        className="pointer-events-none absolute inset-0 z-30"
      />
    </div>
  );
}
