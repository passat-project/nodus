import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { AddMembersDialog } from '../../../shared/chat/conversation-members.js';
import {
  ChatSidePanel,
  CHAT_PANEL_W,
  useChatSidePanel,
} from '../../../shared/chat/chat-side-panel.js';
import { ChannelView } from '../../../shared/chat/channel-view.js';
import { threadWithPanelFits } from '../../../shared/chat/channel-layout.js';
import { ConversationPane } from '../../../shared/chat/conversation-pane.js';
import { isNotesConversation } from '../../../shared/chat/conversations.js';
import { useJumpStore } from '../../../shared/chat/jump-store.js';
import type { NotesSourceId } from '../../../shared/chat/notes-sources-pane.js';
import { useConvRoom } from '../../../shared/socket/use-conv-room.js';
import { VoiceMiniPlayer } from '../../../shared/chat/voice/voice-mini-player.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { useElementFits } from '../../../shared/ui/use-element-fits.js';
import { ConversationBar } from './conversation-bar.js';

/** Ленивые экраны «Избранного» — не грузятся в стартовый чанк до открытия «Избранного». */
const LazyNotesPane = lazy(() =>
  import('../../../shared/chat/notes-pane.js').then((m) => ({ default: m.NotesPane })),
);
const LazyNotesSourceWindow = lazy(() =>
  import('../../../shared/chat/notes-source-window.js').then((m) => ({
    default: m.NotesSourceWindow,
  })),
);

/**
 * Рабочая область беседы — ОДИН код для всех хозяев (`MessengerBody`:
 * страница `/chat` и полноэкранная карточка мессенджера; карточки проекта и
 * сотрудника рендерят колонку обсуждения тем же механизмом shared/chat):
 * бар беседы (в колонке ленты), тело (канал с тредами или личная/групповая
 * лента) и правая панель файлов/ссылок беседы.
 *
 * Хранилище открытого треда выбирает хост: страница — search `?thread=`
 * (deep-link), карточка — локальное состояние (чужой маршруту параметр
 * не пишем).
 *
 * #186: колонка панели хостит и вид «Участники» (ровно поверх тоггл-панели,
 * та же геометрия 1:1): стрелка «назад» при открытой панели «О чате», иначе
 * крестик; окно добавления участников — одно на беседу (кнопки в баре и в
 * панели участников).
 *
 * #1842: три колонки (лента + тред + панель) живут вместе, только если хосту
 * хватает места (`threadWithPanelFits`); иначе открытие панели закрывает тред,
 * открытие треда — панель (мгновенно, без drill-кадра), сужение окна — тред
 * при открытой панели.
 */
export function ChatWorkspace({
  conversation,
  threadRootId,
  onOpenThread,
  onCloseThread,
  onBackToList,
  onConversationRemoved,
  showWallpaper = true,
}: {
  conversation: ConversationListItem;
  threadRootId: string | null;
  onOpenThread: (rootId: string) => void;
  onCloseThread: () => void;
  /** Возврат к списку бесед в мобильном master-detail режиме (#1283). */
  onBackToList?: () => void;
  /** Уход с открытой беседы после выхода или полного удаления (#1687, #1688, #1876). */
  onConversationRemoved?: () => void;
  /** Отключается в мессенджере, где фон лежит на общем правом контейнере (без скачка при Esc). */
  showWallpaper?: boolean;
}) {
  // Панель беседы (закон: у каждого чата) — хостится рабочей областью;
  // тоггл — кнопка СПРАВА ВВЕРХУ бара беседы (канон кнопки «О задаче»).
  // Поиск — вид той же панели (#1846); смена беседы сбрасывает его.
  const panel = useChatSidePanel(conversation.id);
  // Вид правой панели поверх файлов — ОДНО взаимоисключающее состояние
  // («участники» / «обсуждения» / поиск из хука / null = «О чате»): лупа,
  // «Обсуждения», «N участников» и «i» переключают виды без возврата чужого вида (#1839, #1955).
  const [extraView, setExtraView] = useState<'members' | 'threads' | null>(null);
  const [instantClose, setInstantClose] = useState(false);
  const [addMembersOpen, setAddMembersOpen] = useState(false);
  // Окно-источник «Избранного» (#211 Ф3): клик по источнику в панели —
  // лента, выезжающая справа налево поверх витрины; смена беседы сбрасывает.
  const [notesSource, setNotesSource] = useState<NotesSourceId | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const hostFitsWithPanel = useElementFits(
    hostRef,
    (width) => width > 0 && threadWithPanelFits(width, CHAT_PANEL_W),
  );
  const panelColumnOpen = panel.visible || extraView !== null;
  // Смена беседы без ремаунта (карточка мессенджера подменяет верхнюю):
  // виды панели персональны беседе — сбрасываем.
  useEffect(() => {
    setExtraView(null);
    setInstantClose(false);
    setAddMembersOpen(false);
    setNotesSource(null);
  }, [conversation.id]);
  // Сужение окна ниже порога: тред закрывается, панель остаётся (#1842).
  // useLayoutEffect — закрыть тред до кадра, не показывая drill-скачок.
  useLayoutEffect(() => {
    if (isMobile || !threadRootId || !panelColumnOpen || hostFitsWithPanel === null) return;
    if (!hostFitsWithPanel) onCloseThread();
  }, [threadRootId, panelColumnOpen, hostFitsWithPanel, isMobile, onCloseThread]);
  // Подписка на комнату беседы (#104): мгновенные события и typing.
  useConvRoom(conversation.id);
  // Витрина «Избранного» (#171): беседа с собой — плоский поток записей и
  // карточек избранного (не обычная лента).
  const meId = useAuthStore((s) => s.user?.id ?? null);
  const notes = isNotesConversation(conversation, meId);

  function closeThreadIfPanelWontFit() {
    if (!isMobile && threadRootId && hostFitsWithPanel === false) {
      onCloseThread();
    }
  }

  function openPanelView(view: 'members' | 'search' | 'threads') {
    if (view === 'threads' && extraView === 'threads') {
      closeExtraView();
      return;
    }
    closeThreadIfPanelWontFit();
    setInstantClose(false);
    if (view === 'search') {
      setExtraView(null);
      panel.openSearch();
      return;
    }
    panel.backFromSearch();
    setExtraView(view);
  }

  function handleOpenThread(rootId: string) {
    // Панель → тред: если вместе не помещаются, панель закрывается мгновенно
    // (без промежуточного drill-кадра), тред открывается плавно.
    if (!isMobile && panelColumnOpen && hostFitsWithPanel === false) {
      setExtraView(null);
      panel.close();
      setInstantClose(true);
    } else {
      setInstantClose(false);
    }
    onOpenThread(rootId);
  }

  /** Выбор обсуждения из правой панели «Обсуждения» (#1955): сразу закрывает панель,
   *  открывает окно треда рядом с лентой и подматывает ленту к исходному посту. */
  function handleSelectThreadFromPanel(rootId: string) {
    setExtraView(null);
    panel.close();
    setInstantClose(true);
    onOpenThread(rootId);
    useJumpStore.getState().request(conversation.id, rootId, null);
  }

  function closeExtraView() {
    // Стрелка «назад»: под видом участников/обсуждений была открыта панель
    // «О чате» — возвращаемся к файлам; иначе крестик сворачивает колонку целиком.
    setExtraView(null);
    setInstantClose(false);
    if (!panel.open) panel.close();
  }

  function closePanelView() {
    // Крестик панели: сворачивает колонку целиком из ЛЮБОГО вида (файлы,
    // поиск standalone) — правка раунда 4: раньше при открытой панели
    // вложений крестик не срабатывал вовсе.
    setExtraView(null);
    setInstantClose(false);
    panel.close();
  }

  function togglePanel() {
    // Тоггл — про панель «О чате»: из поиска возвращает к файлам (поверх
    // открытой панели — не сворачивая колонку, standalone — открывая файлы),
    // из «Участников»/«Обсуждений» — к файлам или сворачивает колонку. При открытии
    // панели тред закрывается, если три колонки не помещаются.
    if (!panel.open) closeThreadIfPanelWontFit();
    setInstantClose(false);
    setExtraView(null);
    panel.toggle();
  }

  // Обёртка relative shrink-0 удерживает оверлей VoiceMiniPlayer строго под баром без сдвига ленты (#1519).
  const bar = (
    <div className="relative shrink-0">
      <ConversationBar
        conversation={conversation}
        panelOpen={panel.open}
        onPanelToggle={togglePanel}
        onOpenSearch={() => openPanelView('search')}
        onOpenThreads={() => openPanelView('threads')}
        threadsActive={extraView === 'threads'}
        onOpenMembers={() => openPanelView('members')}
        onAddMembers={() => setAddMembersOpen(true)}
        onBackToList={onBackToList}
      />
      <VoiceMiniPlayer />
    </div>
  );

  return (
    // Панель беседы — ПОЛНОВЫСОТНЫЙ сиблинг всей рабочей области (вердикт
    // владельца 15.09.2026, рефы Битрикс24): занимает ВЕРХНИЙ БАР тоже, её
    // шапка (название + крестик у края) продолжает бар, тоггл уезжает влево.
    <div ref={hostRef} className="relative flex h-full min-w-0 flex-1">
      {conversation.type === 'project_channel' ? (
        // Канал: бар беседы — ВНУТРИ колонки ленты (сжимается вместе с ней
        // при открытии полновысотного окна треда — вердикт 15.09.2026).
        <ChannelView
          conversationId={conversation.id}
          threadRootId={threadRootId}
          onOpenThread={handleOpenThread}
          onCloseThread={onCloseThread}
          header={bar}
          threadBarClass="h-14"
          showWallpaper={showWallpaper}
        />
      ) : (
        // Колонка чата: overflow-hidden — на узких окнах лента гибнет в 0
        // (пола на странице мессенджера нет, #211 находка), и без обрезки
        // контент бара выезжал поверх панели «О чате» (огрызки без ellipsis).
        // relative — корень окна-источника «Избранного» (ревизия 05.10):
        // оно выезжает от САМОГО ВЕРХА и перекрывает бар беседы (Telegram).
        <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
          {bar}
          <div className="relative z-0 flex min-h-0 flex-1">
            {notes ? (
              <Suspense fallback={null}>
                <LazyNotesPane conversationId={conversation.id} showWallpaper={showWallpaper} />
              </Suspense>
            ) : (
              <ConversationPane
                conversationId={conversation.id}
                showAuthor={conversation.type !== 'direct'}
                conversation={conversation}
                showWallpaper={showWallpaper}
              />
            )}
          </div>
          {notes && notesSource ? (
            <Suspense fallback={null}>
              <LazyNotesSourceWindow
                conversationId={conversation.id}
                source={notesSource}
                onClose={() => setNotesSource(null)}
              />
            </Suspense>
          ) : null}
        </div>
      )}
      <ChatSidePanel
        conversationId={conversation.id}
        conversation={conversation}
        open={panel.open}
        onClose={closePanelView}
        title={conversation.type === 'project_channel' ? ui.chat.aboutChannel : ui.chat.aboutChat}
        view={extraView ?? panel.view}
        onMembersClose={closeExtraView}
        onThreadsClose={closeExtraView}
        onSelectThread={handleSelectThreadFromPanel}
        onSearchBack={panel.backFromSearch}
        onOpenSearch={() => openPanelView('search')}
        instantClose={instantClose}
        onAddMembers={() => setAddMembersOpen(true)}
        onOpenNotesSource={setNotesSource}
        showChatActions
        onConversationRemoved={onConversationRemoved ?? onBackToList}
      />
      {addMembersOpen ? (
        <AddMembersDialog conversation={conversation} onClose={() => setAddMembersOpen(false)} />
      ) : null}
    </div>
  );
}
