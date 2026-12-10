import { Suspense, useCallback, useEffect } from 'react';
import { Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import type { OpenLetterEvent } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { useAssistantHotkey } from '../../features/assistant/components/assistant-entry.js';
import { AssistantPanel } from '../../features/assistant/components/assistant-panel.js';
import { useNotificationSummary } from '../../features/notifications/api/notifications-api.js';
import { useTabsController } from '../../features/portal-tabs/model/use-tabs-controller.js';
import { SearchCommand } from '../../features/search/components/search-command.js';
import {
  registerCardBridge,
  registerKbPageBridge,
  registerReplaceTopMessenger,
} from '../../shared/lib/card-bridge.js';
import { SurfaceVisibilityProvider } from '../../shared/lib/surface-visibility.js';
import { useAppBadge } from '../../shared/lib/use-app-badge.js';
import { useIsMobile } from '../../shared/lib/use-mobile.js';
import { syncExistingWebPush } from '../../shared/lib/web-push.js';
import { MobileChatLayout } from '../../shared/chat/chat-layout.js';
import { useVisualViewportKeyboard } from '../../shared/lib/use-visual-viewport-keyboard.js';
import { startAttentionTracking } from '../../shared/attention/attention-store.js';
import { startModalLayerTracking } from '../../shared/attention/modal-layers.js';
import { stageMessengerNavigation, stageMessengerThread } from '../../shared/chat/messenger-nav.js';
import { ChatDialogHosts } from '../../shared/chat/dialog-hosts.js';
import { TaskCreateHost } from '../../shared/tasks/task-create-host.js';
import { TypeSettingsHost } from '../automation-hosts.js';
import { ProjectCreateHost } from '../../features/projects/components/project-create-host.js';
import { NumberConfirmHost } from '../../shared/custom-fields/number-confirm.js';
import { AttachmentViewer } from '../../shared/files/attachment-viewer.js';
import { NotificationsCenterDialog } from '../../features/notifications/components/notifications-center-dialog.js';
import { NotificationToasts } from '../../features/notifications/components/notification-toasts.js';
import { useNotificationSink } from '../../features/notifications/model/use-notification-sink.js';
import { usePortalUpdate } from '../../features/portal-update/model/use-portal-update.js';
import { WhatsNewPanel } from '../../features/whats-new/components/whats-new-panel.js';
import { useWhatsNewAutoOpen } from '../../features/whats-new/model/use-whats-new-auto-open.js';
import { useAbsenceStatusSync } from '../../shared/absences/use-absence-status-sync.js';
import { useUnreadTitle } from '../../shared/chat/unread-title.js';
import { useDesktopBridge } from '../../shared/desktop/use-desktop-bridge.js';
import { useTimerWidgetBridge } from '../../features/tasks/model/timer-widget-bridge.js';
import { MobileFloatingTimer } from '../../features/tasks/components/mobile-floating-timer.js';
import { desktopSetUiTheme, isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import { useChatSocket } from '../../shared/socket/use-chat-socket.js';
import { WsDebugBadge } from '../../shared/socket/ws-debug-badge.js';
import { PopupDebugBadge } from '../../shared/desktop/popup-diagnostics-badge.js';
import { FileServersSync } from '../../features/settings/components/file-servers-sync.js';
import { CircuitFrame } from './circuit-frame.js';
import { CardStackHost } from './card-stack-host.js';
import { DownloadsPanelHost } from './downloads-popover.js';
import { AppToaster } from './app-toaster.js';
import { EdgeScrollbar } from './edge-scrollbar.js';
import { LiveGraph } from './live-graph.js';
import { startLayoutJitterLogger } from './layout-jitter-logger.js';
import { NodeRail } from './node-rail.js';
import { MobileBottomNav } from './mobile-bottom-nav.js';
import { MobileTopBar } from './mobile-top-bar.js';
import { useMobileSearchNavigation } from './mobile-search-navigation.js';
import { useMobileExitGuard } from './mobile-exit-guard.js';
import { useMobileLayerHistory } from './mobile-layer-history.js';
import { useMobileTabSwipes } from './mobile-tab-swipes.js';
import { useMobileSheetGestures } from './mobile-sheet-gestures.js';
import { useMobileAssistantHistory } from './mobile-assistant-history.js';
import { PwaInstallBanner, PwaIosInstallSheet } from './pwa-install-ui.js';
import { startModuleWarmup } from './module-warmup.js';
import { EDGE_W_COLLAPSED, RightRail } from './right-rail.js';
import { useRailHidden } from './rail-visibility.js';
import { ShellPanel } from './shell-panel.js';
import { useShellStore } from './shell-store.js';
import { TopBar } from './top-bar.js';
import { useCardStack, useOpenCard, useOpenCards, useReplaceTopCard } from './use-card-stack.js';
import { useLinkInterception } from './use-link-interception.js';
import { useSearchShortcut } from './use-search-shortcut.js';
import { startSearchSession } from '../../features/search/model/search-session.js';
import { startNotificationsSession } from '../../features/notifications/model/notifications-session.js';
import { startChatDraftsSession } from '../../shared/chat/chat-drafts-session.js';
import { startPreferencesSync } from '../../shared/preferences/ui-prefs-sync.js';
import { startViewsSession } from '../../shared/views/views-session.js';

function ShellFallback() {
  return (
    <div className="flex h-full flex-col gap-4 p-6">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="w-full flex-1" />
    </div>
  );
}

/** Каркас приложения (§10.2) в теме «Инструмент»: рейка-магистраль 240px ·
 * топбар · правая полоса 56px · слайдеры. Фон — плоский (реф node-based UI);
 * легаси-граф монтируется только в нагрузочном режиме `?stress=N` (harness
 * для будущей итерации живого фона, тест graph-stress). */
export function AppShell() {
  const theme = useShellStore((s) => s.theme);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isMobile = useIsMobile();
  useMobileExitGuard(isMobile);
  useMobileLayerHistory(isMobile);
  useMobileTabSwipes(isMobile);
  useMobileSheetGestures(isMobile);
  useMobileAssistantHistory(isMobile);
  const openCard = useOpenCard();
  const openCards = useOpenCards();
  const cardStack = useCardStack();
  const mobileSearch = useMobileSearchNavigation(isMobile, cardStack.length > 0);
  const replaceTopCard = useReplaceTopCard();

  // Отслеживание экранной клавиатуры на мобильных (iOS Safari + Android Chrome).
  useVisualViewportKeyboard(isMobile);

  // Синхронизация красного счётчика на иконке установленного PWA (Badging API).
  const { data: notificationSummary } = useNotificationSummary();
  useAppBadge(notificationSummary?.attention ?? 0);

  // При чтении беседы сохраняем разделы внизу, но не дублируем её собственную шапку.
  const inMobileConversation =
    isMobile && pathname.startsWith('/chat/') && pathname.length > '/chat/'.length;
  // Меню разделов видно всегда (#1283): карточки, беседы и окно ИИ «Nodus» парят над ним.
  // Ссылки портала (#644, #1126): внутренние карточки — стеком, адреса своего
  // портала — роутером (модификатор/средний клик — новой вкладкой), внешние в
  // десктопе — системным браузером через мост open_external.
  useLinkInterception(
    openCards,
    useCallback((href: string) => void navigate({ href }), [navigate]),
  );
  // Геометрия вьюера вложений = канон карточек (ADR-0009): правый край у
  // служебной полосы; на модуле мессенджера и на мобильном полоса скрыта — stripW=0.
  const railHidden = useRailHidden();
  const viewerStripW = isMobile || railHidden ? 0 : EDGE_W_COLLAPSED;
  useAssistantHotkey();
  // WS чата (#104): живёт с сессией, тихий статус; поллинг — fallback.
  useChatSocket();
  // Детект обновления портала (#1038): сверка версии сборки с /version.json
  // по фокусу/интервалу/реконнекту сокета; UI-индикация — следующая фаза.
  usePortalUpdate();
  useNotificationSink();
  // Отсутствия (#1097): один запрос статусов «кого сейчас нет» на портал —
  // значки у имён в выборе людей, чатах и карточках читают его из стора.
  useAbsenceStatusSync();
  // «Что нового» (#386): после обновления прода панель выезжает сама один раз.
  useWhatsNewAutoOpen();
  // Диагностика «карточка дёргается» (#132 р.11): только ?wsdebug=1 — кадровые
  // логи [jitter] смещений ключевых контейнеров (см. layout-jitter-logger).
  useEffect(() => {
    const stopJitter = startLayoutJitterLogger();
    // Модель внимания (#770, ADR-0038): видимость/фокус окна и ввод —
    // единый источник для квитанций прочтения, попапов и догона ленты.
    const stopAttention = startAttentionTracking();
    // Модальные слои (#809): просмотрщик/окна Radix перекрывают поверхность —
    // реестр даёт гейтам прочтения и попапов признак «накрыто».
    const stopModalLayers = startModalLayerTracking();
    // Личные настройки (#745): GET после входа + debounce PUT изменений;
    // при смене пользователя стор перечитывает свой localStorage-ключ.
    const stopPreferences = startPreferencesSync();
    // Черновики чата — на пользователя (AUD-005): вход читает ключ вошедшего,
    // выход не оставляет текст предыдущего сотрудника в памяти вкладки.
    startChatDraftsSession();
    // Настройка колонок списков — тоже на пользователя (#876, AUD-005):
    // чужой вид не применяется, повторный вход возвращает свой.
    startViewsSession();
    // Строка и фильтры поиска — на пользователя (#952, AUD-005): вышедший
    // сотрудник не оставляет свой запрос следующему в этой вкладке.
    startSearchSession();
    // Личные будила уведомлений (тосты, сводная, карточка) — на пользователя
    // (AUD-005): следующий вошедший не видит превью чужих сообщений.
    startNotificationsSession();
    // Чанки остальных разделов и движок PDF — в свободное время (#1051):
    // следующий клик по разделу не ждёт загрузки.
    void startModuleWarmup();
    // Тихая пересинхронизация Web Push подписки, если разрешение уже выдано (#1283).
    void syncExistingWebPush();
    // #1032: всё, что навешивает слушатели/циклы, снимается при размонтировании
    // (иначе rAF-логгер и подписки живут после сноса дерева).
    return () => {
      stopJitter();
      stopAttention();
      stopModalLayers();
      stopPreferences();
    };
  }, []);
  // (N) Nodus в заголовке вкладки (#124): сигнал фоновой вкладке.
  useUnreadTitle();
  // Мост десктоп-оболочки (#254): попапы-ответы, deep link, видимость трея.
  // Открытие письма из попапа (#618) — через стек карточек (app-слой);
  // колбэк стабилен (useCallback): ре-бинд слушателей моста — только на
  // монтировании, лишний shellReady/запрос проверки обновлений не летит.
  const openLetterFromPopup = useCallback(
    ({ letterId }: OpenLetterEvent) => openCard({ kind: 'letter', id: letterId }),
    [openCard],
  );
  useDesktopBridge({ onOpenLetter: openLetterFromPopup });
  // Плашка таймера оболочки (#1049): пуш состояния таймера/настроек/темы и
  // действия из плашки (pause/resume/stop/open-task/update-settings).
  useTimerWidgetBridge();
  // Тосты уведомлений (#100): поверх карточек (z-[70] внутри хоста).
  const stressMode =
    typeof window !== 'undefined' &&
    Number(new URLSearchParams(window.location.search).get('stress') ?? 0) >= 1000;
  // Панель безрамочного окна (ADR-0055, #1038): браузерный верх оболочки —
  // первая строка окна над всей мягкой рамой; в браузере каркас без неё.
  const inShell = isDesktopShell();
  // Вкладки браузерного типа (#1038 фаза C): единственная точка монтажа
  // контроллера (seeding/restore, применение намерений, запись навигаций).
  // Внутри гард isDesktopShell(): в браузере подписок нет, стор не активен.
  useTabsController();

  // Мост shared→стек карточек (порт-адаптер, card-bridge.ts): shared-слой
  // открывает карточки, не импортируя каркас (направление слоёв, аудит #45).
  useEffect(
    () =>
      registerCardBridge((ref, sourceRect) =>
        openCard(ref as Parameters<typeof openCard>[0], sourceRect),
      ),
    [openCard],
  );

  // Мост shared→навигация на статью БЗ с якорем `#headingSlug` (#1209).
  useEffect(
    () =>
      registerKbPageBridge((pageId, headingSlug) => {
        void navigate({
          to: '/company/kb/pages/$pageId',
          params: { pageId },
          ...(headingSlug ? { hash: headingSlug } : {}),
        });
      }),
    [navigate],
  );

  // Подмена верхней мессенджер-карточки (вердикт 25.09, п.4; #1264): переход к
  // беседе-приёмнику пересылки/поиска происходит ВНУТРИ открытого слайдера
  // (замена id без ремаунта + явная навигация живой карточки на случай, если
  // `?cards=` уже указывает на `conversationId`, а локальный state ушёл в другую беседу).
  useEffect(
    () =>
      registerReplaceTopMessenger(({ conversationId, threadRootId }) => {
        const top = cardStack[cardStack.length - 1];
        if (!top || top.kind !== 'messenger') return false;
        stageMessengerThread(conversationId, threadRootId);
        stageMessengerNavigation(conversationId, threadRootId);
        replaceTopCard({ kind: 'messenger', id: conversationId });
        return true;
      }),
    [cardStack, replaceTopCard],
  );

  useEffect(() => {
    const root = document.documentElement;
    // Дефолт — СВЕТЛАЯ (вердикт владельца 15.09.2026): она в :root без
    // атрибута; тёмная включается data-theme='dark' (до первой отрисовки
    // persisted-выбор ставит inline-скрипт index.html — без вспышки).
    if (theme === 'light') delete root.dataset.theme;
    else root.dataset.theme = theme;
    // Синхронизация системной статус-строки PWA (Android/iOS) с темой портала (#1283).
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', theme === 'dark' ? '#0a0a0b' : '#f4f2f0');
    }
    // Десктоп-оболочка (#254): попапы следуют теме ПРИЛОЖЕНИЯ, не Windows.
    void desktopSetUiTheme(theme);
  }, [theme]);

  // Глобальный хоткей Ctrl+K / Cmd+K (включая русскую раскладку, #952, #1264).
  useSearchShortcut();

  return (
    <MobileChatLayout value={isMobile}>
      <TooltipProvider>
        {/* Снимок разрешённых файловых серверов (#558) для действий у пути. */}
        <FileServersSync />
        <a
          href="#content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:border focus:border-border focus:bg-card focus:px-3 focus:py-2 focus:text-sm"
        >
          {ui.common.skipToContent}
        </a>
        <div
          className={cn(
            'flex flex-col overflow-hidden bg-background',
            // Отступ под клавиатуру — только когда поле в самой оболочке (композер чата, карточка):
            // клавиатура из шторки не сжимает приложение под ней (#1283).
            isMobile ? 'h-dvh pb-[var(--shell-keyboard-inset,0px)]' : 'h-screen',
          )}
        >
          {/* Панель безрамочного окна (#1038): первая строка окна над всей
            мягкой рамой — только в оболочке; каркас ниже не меняется. */}
          {inShell ? <ShellPanel /> : null}
          <div className="flex min-h-0 min-w-0 flex-1">
            {!isMobile && stressMode ? <LiveGraph /> : null}
            {!isMobile ? <NodeRail /> : null}
            <div className="relative flex min-w-0 flex-1">
              {/* Мягкая рама рабочей области: на десктопе и телефоне — парящая карточка на фоне (#1283). */}
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                <div
                  // relative — якорь и обрезка окна ассистента: absolute-потомок
                  // без позиционированного предка якорится к колонке и НЕ
                  // обрезается overflow-hidden рамы (торчал над шапкой и за края).
                  className={cn(
                    'relative flex min-h-0 flex-1 flex-col overflow-hidden bg-card',
                    // Телефон (#1283): та же парящая рама, что на десктопе, — единая
                    // карточка `bg-card` с мягкой тенью `frame-shadow` в светлой теме
                    // и без теней с тонким контуром в тёмной теме над фоном `bg-background`.
                    isMobile
                      ? 'frame-shadow mx-2 mt-[max(env(safe-area-inset-top,0px),8px)] mb-1.5 rounded-[18px] dark:ring-1 dark:ring-border/80'
                      : 'frame-shadow mt-2 mb-2 ml-2 rounded-2xl',
                  )}
                  data-soft-frame
                >
                  {isMobile ? (
                    inMobileConversation ? null : (
                      <>
                        <MobileTopBar onSearch={mobileSearch.open} />
                        <PwaInstallBanner />
                      </>
                    )
                  ) : (
                    <TopBar />
                  )}
                  {/* Личные уведомления — колонка ПОД линией топбара (#1038):
                    absolute внутри рамы, якорится к реальному низу шапки
                    (3.5rem в том же rem-пространстве + ясный зазор), правый
                    край — по кромке иконок шапки (right-4 = её px-4). */}
                  <NotificationToasts />
                  <div id="content" className="relative flex min-h-0 flex-1 flex-col">
                    {/* Непустой стек карточек НАКРЫВАЕТ страницу (ADR-0009):
                      поверхность раздела не видна — её чаты не читают и не
                      глушат попапы (#770). Карточки живут снаружи провайдера. */}
                    <SurfaceVisibilityProvider visible={cardStack.length === 0}>
                      <Suspense fallback={<ShellFallback />}>
                        <Outlet />
                      </Suspense>
                    </SurfaceVisibilityProvider>
                  </div>
                  {/* Мобильный плавающий таймер внизу по центру островка между «Фильтры» и `+` (#1283). */}
                  {isMobile && !inMobileConversation && cardStack.length === 0 ? (
                    <MobileFloatingTimer />
                  ) : null}
                  {/* Окно ассистента: плавающий лист поверх правой части рамы
                    (на мобильном — полноэкранный оверлей поверх всего экрана). */}
                  <AssistantPanel />
                </div>
                {isMobile ? <MobileBottomNav /> : null}
                {/* Стек карточек сущностей поверх раздела (ADR-0009, ?cards=) */}
                <CardStackHost />
                {/* Единая панель «Загрузки» (#1358): пристыкована к верхнему и правому краю рамы */}
                {inShell && !isMobile ? <DownloadsPanelHost /> : null}
              </div>
              {!isMobile ? <RightRail /> : null}
            </div>
          </div>
        </div>
        {!isMobile ? <CircuitFrame /> : null}
        {!isMobile ? <EdgeScrollbar /> : null}
        {isMobile && <PwaIosInstallSheet />}
        <WsDebugBadge />
        {/* Диагностика попапов (#811): только ?wsdebug=1, журнал решений гейта. */}
        <PopupDebugBadge />
        <SearchCommand mobileLayer={mobileSearch.layer} />
        <NotificationsCenterDialog />
        <WhatsNewPanel />
        <ChatDialogHosts />
        {/* Единое окно создания задачи (#432): один хост на все входы. */}
        <TaskCreateHost />
        {/* Окно настроек типа (#857): карточки типов живут в стеке `?cards=`
          поверх ЛЮБОГО раздела и переживают смену раздела (ADR-0009) —
          их шестерёнка и «⋯ → Настройки типа…» обязаны работать и вне
          «Автоматизации», поэтому хост монтирует шелл, а не маршрут. */}
        <TypeSettingsHost />
        {/* Единое окно создания проекта (#52): журнал и пикер проекта. */}
        <ProjectCreateHost />
        {/* Окно «В номере есть незаполненное поле» (#630): одно на все
          действия, выдающие номер (кнопка процесса, создание, смена типа). */}
        <NumberConfirmHost />
        <AttachmentViewer stripW={viewerStripW} />
        <AppToaster theme={theme} isMobile={isMobile} />
      </TooltipProvider>
    </MobileChatLayout>
  );
}
