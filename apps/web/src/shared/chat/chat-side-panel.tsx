import { ArrowLeft, Info, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationListItem, VaultItemType } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { ChatSearchPanel } from './chat-search-panel.js';
import { isNotesConversation } from './conversations.js';
import { ConversationMembersPanel } from './conversation-members.js';
import { backlinkTargetFromConversation, type BacklinkTarget } from './backlinks-api.js';
import { BacklinksWindow } from './backlinks-window.js';
import { ChatFavoritesWindow } from './chat-favorites-window.js';
import { ChatProfilePane } from './chat-profile-pane.js';
import { useFavorites } from './favorites-api.js';
import { NotesSourcesPane, type NotesSourceId } from './notes-sources-pane.js';
import { useConversationFavoritesCount } from './vault-api.js';
import { VaultWindow } from './vault-window.js';

import { registerModalLayer } from '../attention/modal-layers.js';
import { consumeEscape, hasOpenPopperLayer, isEscapePassthrough } from '../lib/overlay-layers.js';
import { useAuthStore } from '../auth-store.js';
import { usePanelExpanded } from '../lib/panel-expanded.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { DRAWER_WIDTH_TRANSITION } from '../ui/panel/drawer-motion.js';
import { useFrameReady } from '../ui/use-frame-ready.js';
import { uiPx } from '../ui/ui-scale.js';

/** Ширина вталкивающей панели беседы: контейнер уменьшает чат на неё. */
export const CHAT_PANEL_W = uiPx(300);

/** Минимум ЛЕНТЫ при открытой панели (вердикт владельца: 280 — «слишком
 *  малая») и соответствующий минимум всей колонки чата. */
export const MIN_FEED_WITH_PANEL = uiPx(360);
export const MIN_COLUMN_WITH_PANEL = MIN_FEED_WITH_PANEL + CHAT_PANEL_W;

/**
 * Состояние панели беседы: обёртка монтируется СРАЗУ и ПОСТОЯННО (w-0), а
 * контент — лениво на первом открытии и далее остаётся (приём обёртки
 * панели «О задаче»: первый тоггл не платит маунтом панели и данных в
 * кадрах анимации — рывка нет, баг-вердикт владельца 15.09.2026).
 */
export function useChatSidePanel() {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  const close = useCallback(() => setOpen(false), []);
  return { open, toggle, close };
}

/**
 * ЗАКОН (вердикт владельца 2026-09-11): где чат — там правая панель с
 * файлами и ссылками беседы. Канон — панель «О задаче»: ВТАЛКИВАЮЩАЯ
 * колонка справа (не оверлей — композер и лента доступны), тоггл — кнопка
 * СПРАВА ВВЕРХУ в шапке беседы (её рисует контейнер: страница мессенджера
 * или колонка чата карточки). Панель двигает область чата; когда чат уже на
 * минимальной ширине — выталкивает левую часть (auto-колонки grid).
 * В карточке задачи её роль играет панель «О задаче» (те же секции +
 * история и избранное).
 *
 * Панель — ОДНА на беседу (хостится контейнером), НЕ на зону: окно треда
 * рядом с лентой (#42) не умножает правых панелей (research OpenClaw:
 * несколько rail'ов съедают ширину ленты и множат границы ресайза).
 *
 * #1691: в обычной беседе панель — профиль чата с категориями вложений и
 * строкой «Избранное» (личные закладки этого чата с метками и прыжком);
 * в чате «Избранное» панель показывает ИСТОЧНИКИ звёзд (NotesSourcesPane).
 * Клик открывает окно категории (VaultWindow) или «Избранного»
 * (ChatFavoritesWindow) поверх всей панели — только «назад», без крестика.
 * Скоуп-тоггл «Вся беседа/Этот тред» снят (в Telegram/Битриксе его нет).
 *
 * ГЕОМЕТРИЯ (вердикт владельца 15.09.2026, рефы Битрикс24): панель —
 * ПОЛНОВЫСОТНАЯ колонка-сиблинг всего контента хоста: занимает ВЕРХНИЙ БАР
 * тоже. Её верхняя строка (высотой в бар хоста, `headerClass`) = название
 * панели («О чате»/«О канале»/«О проекте») СЛЕВА + крестик У САМОГО КРАЯ
 * справа; никаких внутренних перегородок в баре. Кнопка-тоггл остаётся в
 * баре беседы и уезжает ВЛЕВО при раскрытии (бар хоста сужается панелью).
 *
 * ПЕРВОЕ открытие — ПЛАВНОЕ (баг-вердикт владельца 15.09.2026): панель
 * монтируется в момент первого открытия, свежему элементу transition идти
 * неоткуда — появлялась рывком. Монтируем в покое (w-0) и раскрываем классом
 * ПОСЛЕ двух кадров (`useFrameReady`) — transition стартует с первого кадра.
 */
export function ChatSidePanel({
  conversationId,
  conversation,
  backlinkTarget,
  open,
  onClose,
  title,
  headerClass = 'h-14',
  widthPx,
  view = 'files',
  onMembersClose,
  onSearchBack,
  onOpenSearch,
  onAddMembers,
  onOpenNotesSource,
  showChatActions = false,
  onConversationRemoved,
}: {
  /** Идентификатор беседы; `null`/`undefined` допустим для пустых папок с `backlinkTarget` (Р10 #1395). */
  conversationId?: string | null;
  /** Беседа для вида «Участники» (#186) и профиля (ревизия 05.10): роли,
   *  права матрицы, аватар/подпись/звук. */
  conversation?: ConversationListItem | null;
  /** Цель раздела «Обратные ссылки» (#1395); без явной — вычисляется из `conversation`. */
  backlinkTarget?: BacklinkTarget | null;
  open: boolean;
  onClose: () => void;
  title: string;
  /** Высота верхней строки панели = высота верхнего бара хоста (линия
   *  border-b продолжаются друг в друга). */
  headerClass?: string;
  /** Ширина колонки в CSS px (карточки с областями вкладок): по умолчанию
   *  rem-класс 18.75rem масштабируется ui-scale, а solver карточки считает
   *  экранные px — без явной ширины панель вылезала бы за расчётную. */
  widthPx?: number;
  /** Вид колонки (#186 + поиск 04.10): файлы/ссылки («О чате»), участники —
   *  панель участников стоит РОВНО ПОВЕРХ тоггл-панели (та же колонка 1:1),
   *  поиск — лупа в шапке беседы раскрывает ту же панель с поисковой
   *  строкой и топ-выдачей (модель Битрикс24, вердикт владельца 04.10). */
  view?: 'files' | 'members' | 'search';
  /** Выход из вида участников: назад к файлам (если панель была открыта)
   *  или свернуть колонку — решает хост. */
  onMembersClose?: () => void;
  /** Выход из вида поиска «назад» — к панели вложений (колонка открыта). */
  onSearchBack?: () => void;
  onOpenSearch?: () => void;
  /** Открыть окно добавления участников (кнопка «Добавить»). */
  onAddMembers?: () => void;
  /** Клик по источнику в панели чата «Избранное» (#211 Ф3) — хост открывает
   *  окно-фильтр поверх витрины. */
  onOpenNotesSource?: (source: NotesSourceId) => void;
  /** Показывать действия выхода и админского удаления в профиле беседы (#1687, #1688). */
  showChatActions?: boolean;
  /** Вызывается после успешного выхода или удаления беседы. */
  onConversationRemoved?: () => void;
}) {
  const isMobile = useIsMobile();
  const meId = useAuthStore((s) => s.user?.id ?? null);
  // Чат «Избранное»: панель — источники звёзд (Ф3), НЕ хранилище файлов.
  const isNotes = Boolean(conversation && isNotesConversation(conversation, meId));
  // Окно категории витрины (ревизия 05.10), «Избранное» беседы (#1691) и «Обратные ссылки» (#1395).
  const [vaultType, setVaultType] = useState<VaultItemType | null>(null);
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const [backlinksOpen, setBacklinksOpen] = useState(false);
  const effectiveBacklinkTarget = backlinkTarget ?? backlinkTargetFromConversation(conversation);
  const conversationFavoritesCount = useConversationFavoritesCount(
    conversationId,
    Boolean(open && !isNotes && conversationId),
  );
  // Карточки звёзд для категорий «Избранного» (режим окна): тот же кэш,
  // что у витрины чата (ключ useFavorites() — без фильтров).
  const favorites = useFavorites();
  const favoriteCards = useMemo(
    () => (favorites.data?.pages ?? []).flatMap((page) => page.items),
    [favorites.data],
  );
  // Плавное ПЕРВОЕ открытие: монтируемся в покое (w-0), класс раскрытия —
  // после двух кадров (useFrameReady), transition идёт с первого кадра.
  // Но если карточка-слайдер ещё в FLIP-раскрытии (`!panelExpanded`), а панель
  // уже открыта по сохранённым настройкам — она сразу стоит в целевой ширине
  // без transition поверх FLIP-анимации.
  const panelExpanded = usePanelExpanded();
  const ready = useFrameReady();
  // Контент панели монтируется ВМЕСТЕ с панелью — ещё в свёрнутом виде: НИ
  // один выезд колонки не платит маунтом в кадрах анимации (ленивый маунт
  // первого открытия давал «гармошку» выезда, 04.10 р.6).
  const columnOpen = open || view !== 'files';
  const shown = columnOpen && (ready || !panelExpanded);
  // Окно категории персонально беседе и виду: смена беседы (карточка
  // подменяет без ремаунта), свёртка колонки и чужие виды сбрасывают.
  useEffect(() => {
    setVaultType(null);
    setFavoritesOpen(false);
    setBacklinksOpen(false);
  }, [conversationId, effectiveBacklinkTarget?.id, effectiveBacklinkTarget?.kind, open, view]);

  const panelRef = useRef<HTMLDivElement>(null);
  // На мобильном боковая панель «О чате / Участники / Поиск» полноэкранно
  // накрывает ленту (`absolute inset-0 z-30`) — пока она открыта, чат под ней
  // не должен читать входящие (#1516).
  useEffect(() => {
    if (!isMobile || !columnOpen || !panelRef.current) return;
    return registerModalLayer(panelRef.current);
  }, [isMobile, columnOpen]);

  // Первый `Escape` при открытой боковой панели закрывает её (канон «один
  // Escape = один слой», #1569), чтобы не закрывать всю беседу под панелью.
  useEffect(() => {
    if (!columnOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented && !isEscapePassthrough(event)) return;
      if (hasOpenPopperLayer()) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select')) return;
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs.length > 0) {
        const top = dialogs[dialogs.length - 1];
        const mine = panelRef.current?.closest('[role="dialog"]') ?? null;
        if (top !== mine) return;
      }
      event.preventDefault();
      consumeEscape(event);
      if (vaultType !== null) setVaultType(null);
      else if (favoritesOpen) setFavoritesOpen(false);
      else if (backlinksOpen) setBacklinksOpen(false);
      else if (view === 'members') (onMembersClose ?? onClose)();
      else if (view === 'search') (open && onSearchBack ? onSearchBack : onClose)();
      else onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [
    columnOpen,
    vaultType,
    favoritesOpen,
    backlinksOpen,
    view,
    open,
    onMembersClose,
    onSearchBack,
    onClose,
  ]);

  return (
    <div
      ref={panelRef}
      data-chat-side-panel-open={columnOpen ? 'true' : undefined}
      aria-hidden={!columnOpen}
      inert={!columnOpen}
      className={cn(
        isMobile
          ? cn(
              'absolute inset-0 z-30 h-full w-full overflow-hidden bg-card transition-opacity duration-200',
              columnOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
            )
          : cn(
              'h-full shrink-0 overflow-hidden',
              panelExpanded && DRAWER_WIDTH_TRANSITION,
              !widthPx && (shown ? 'w-[18.75rem]' : 'w-0'),
            ),
      )}
      style={!isMobile && widthPx ? { width: shown ? widthPx : 0 } : undefined}
    >
      <aside
        data-no-swipe=""
        className={cn(
          'relative flex h-full flex-col bg-card',
          isMobile ? 'w-full' : cn('border-l border-border', !widthPx && 'w-[18.75rem]'),
        )}
        style={!isMobile && widthPx ? { width: widthPx } : undefined}
      >
        {/* Верхняя строка панели — НА УРОВНЕ бара хоста: название слева,
            крестик у самого правого края (реф Битрикс24, вердикт владельца
            15.09.2026); border-b продолжает линию бара хоста. Вид участников
            (#186): у края СЛЕВА стрелка «назад», если под ним открыта панель
            «О чате» (возврат к файлам), иначе крестик (свернуть колонку).
            Вид поиска (04.10, раунд 4): строки НЕТ — шапку рисует сам поиск
            (крестик/«назад» + строка-пилюля, реф Битрикс24). */}
        {view !== 'search' ? (
          <div
            className={cn(
              'flex shrink-0 items-center gap-2 border-b border-border px-3',
              headerClass,
            )}
          >
            {view === 'members' ? (
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0 hover:bg-accent"
                onClick={onMembersClose ?? onClose}
                aria-label={open ? ui.chat.membersBack : ui.common.close}
                title={open ? ui.chat.membersBack : ui.common.close}
              >
                {open ? <ArrowLeft /> : <X />}
              </Button>
            ) : null}
            <NodeLabel
              label={
                view === 'members' ? ui.chat.membersPanelTitle : isNotes ? ui.chat.notes : title
              }
            />
            {view !== 'members' ? (
              <Button
                variant="ghost"
                size="icon"
                className="ml-auto shrink-0 hover:bg-accent"
                onClick={onClose}
                aria-label={ui.common.close}
              >
                <X />
              </Button>
            ) : null}
          </div>
        ) : null}
        {view === 'members' && conversation ? (
          <ConversationMembersPanel
            conversation={conversation}
            onAddMembers={onAddMembers ?? (() => {})}
          />
        ) : (
          <>
            {/* Панель вложений/источников: смонтирована ПОСТОЯННО после
                первого открытия (без ремаунтов при смене видов — плавность
                анимаций колонки); в режиме поиска скрыта CSS — поиск стоит
                ПОВЕРХ неё. */}
            <div
              className={cn(
                'flex min-h-0 flex-1 flex-col overflow-y-auto p-4',
                view === 'search' && 'hidden',
              )}
            >
              {isMobile && onOpenSearch && (
                <button
                  type="button"
                  onClick={onOpenSearch}
                  className="mb-2 min-h-12 w-full rounded-xl bg-muted/70 px-3 text-left text-sm font-medium text-foreground"
                >
                  {ui.chat.searchMessages}
                </button>
              )}
              {isNotes ? (
                <NotesSourcesPane
                  onOpenSource={onOpenNotesSource ?? (() => {})}
                  onOpenVaultType={setVaultType}
                />
              ) : (
                /* Закрепов в панели НЕТ (вердикт владельца 24.09, #91):
                    обзор закрепов — пин-бар ленты; панель — профиль беседы
                    (ревизия 05.10): аватар, «Звук», категории-счётчики. */
                <ChatProfilePane
                  conversationId={conversationId}
                  conversation={conversation}
                  backlinkTarget={effectiveBacklinkTarget}
                  favoritesCount={conversationFavoritesCount}
                  onOpenVaultType={conversationId ? setVaultType : undefined}
                  onOpenFavorites={conversationId ? () => setFavoritesOpen(true) : undefined}
                  onOpenBacklinks={
                    effectiveBacklinkTarget ? () => setBacklinksOpen(true) : undefined
                  }
                  showChatActions={showChatActions}
                  onConversationRemoved={onConversationRemoved}
                />
              )}
            </div>
            {/* Поиск — ПОВЕРХ панели вложений (кнопка «назад», канон вида
                участников) или standalone (крестик). Смонтирован ВСЕГДА:
                первый выезд панели — чистая смена классов, тот же ритм
                анимации, что у вложений/участников (ремаунт в кадре
                анимации давал «инерцию с запаздыванием», 04.10 р.5). */}
            {conversationId ? (
              <ChatSearchPanel
                conversationId={conversationId}
                isFavorites={isNotes}
                active={view === 'search'}
                overFiles={open}
                onBack={onSearchBack ?? onClose}
                onClose={onClose}
                className={view !== 'search' ? 'hidden' : undefined}
              />
            ) : null}
          </>
        )}
        {/* Окно категории витрины (ревизия 05.10): absolute на КОРНЕ aside —
            перекрывает и верхний бар панели; смонтировано всегда (закон
            выдвижных поверхностей, w-0 в покое). «Избранное» — карточный
            режим (категории считают ЗВЁЗДЫ, не беседу «Избранное»). */}
        {conversationId ? (
          <VaultWindow
            conversationId={conversationId}
            type={vaultType}
            cards={isNotes ? favoriteCards : undefined}
            onClose={() => setVaultType(null)}
          />
        ) : null}
        {conversationId && !isNotes ? (
          <ChatFavoritesWindow
            conversationId={conversationId}
            open={favoritesOpen}
            onClose={() => setFavoritesOpen(false)}
            headerClass={headerClass}
          />
        ) : null}
        {effectiveBacklinkTarget ? (
          <BacklinksWindow
            target={effectiveBacklinkTarget}
            open={backlinksOpen}
            onClose={() => setBacklinksOpen(false)}
            headerClass={headerClass}
          />
        ) : null}
      </aside>
    </div>
  );
}

/** Кнопка тоггла панели беседы и вложений — кружок `Info` (#1199: визуально
 *  отделена от кнопки разделения вкладок `SquareSplitHorizontal`). При открытой
 *  панели уезжает влево: панель занимает её место в баре (вердикт 15.09.2026). */
export function ChatPanelToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={ui.chat.panelTitle}
      title={ui.chat.panelTitle}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-lg p-2 transition-colors hover:bg-accent max-md:size-10',
        open ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      <Info className="size-4" strokeWidth={1.75} />
    </button>
  );
}
