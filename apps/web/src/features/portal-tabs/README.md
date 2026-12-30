# Фича portal-tabs — web (#1038 фаза C, #1992)

Независимые живые вкладки десктоп-оболочки Nodus (ADR-0055, #1992): полоса
вкладок живёт в панели безрамочного окна (`app/shell/shell-panel.tsx`), поэтому
вся фича активна ТОЛЬКО в десктоп-оболочке (`isDesktopShell()`). Обычный браузер
остаётся на прежнем `BrowserRouter` (`app/shell/app-shell.tsx`).

## Архитектура живых вкладок (`app/shell/tab-runtime/`)

- **Двухслойный каркас (`DesktopWorkspaceShell` + `TabShellPane`):** сетевые/сессионные
  хуки, `ShellPanel` (`z-[85]`), `NodeRail`, `RightRail`, `CircuitFrame`, `EdgeScrollbar`,
  глобальные окна (`Ctrl+K`, Центр уведомлений, «Что нового», ИИ-ассистент, «Загрузки» на `z-[90]`)
  и фоновый `GlobalVoiceMiniPlayer` монтируются 1 раз на окно. Каждая «тёплая» вкладка из
  `mountedIds` рендерится в React 19.3 `<Activity mode={isActive ? 'visible' : 'hidden'}>`
  с внешними провайдерами (`TabContextProvider`, `OverlayScope`, `SurfaceVisibilityProvider`,
  защёлкнутый `PortalContainerProvider` `z-[70]` с `--tab-portal-top: 40px` для верхнего отступа
  подсказок (`TooltipContent`) и задников `Dialog`/`Sheet` под панелью окна, #2035)
  **до** собственного `<RouterProvider router={tabRouter} />`.
- **Per-tab `MemoryRouter` (`tab-router-factory.ts`, `app/router-routes.ts`):** каждая вкладка
  получает свежий экземпляр `routeTree` (`buildShellChildRoutes`) и `createMemoryHistory`.
  Кнопки `◀ ▶` вызывают `activeTabRouter.history.back()/forward()`, а `history.subscribe`
  зеркалирует `(entries, index, url)` в `usePortalTabsStore` (лимит 50).
- **Изоляция 14 экранных сторов (`shared/lib/tab-scoped-store.ts`):** просмотрщик файлов,
  медиа-лайтбокс, 6 диалогов чата, создание задачи/проекта, настройки типа, подтверждение номера,
  мультиселект, прыжок/вспышка, докрутка, открытие беседы, редактор маршрута (`useRouteDocStore`)
  и `cardClosing`/`lastSource` (`card-motion-store.ts`) изолированы по `tabId`.
- **Keep-alive просмотрщик файлов (`TabViewerKeepAliveHost`):** живёт ВНЕ `<Activity>` со своим
  `PortalContainerProvider` на слот (`z-[80]`, `--tab-portal-top: 40px` — подсказки в шапке
  просмотрщика остаются под панелью окна, #2035). При уходе со вкладки слот получает
  `visibility: hidden`, `zIndex: -1`, `inert` и `data-tab-hidden="true"` без `display: none`
  и без размонтирования iframe ONLYOFFICE (возврат за 0 мс); видео/аудио ставятся на паузу,
  смена прав пользователя (`permissions`) закрывает просмотрщики всех вкладок.

## Модель (`model/tabs-store.ts`, `model/tabs-store-utils.ts`)

- Персистится (`tabs-persist.ts`, per-user ключ `nodus-portal-tabs-v1:<userId>`) только состав
  вкладок (`id`, `url`, `pinned`) и `activeId`. Сессионные поля: `histories`, `mountedIds`,
  `lastActiveAt`, `reloadNonce`, `title` (привязан к `tabId`).
- **Sleeping Tabs (Р11):** без жёсткого лимита вкладок. При старте монтируется только активная;
  `openTab(url, { focus: false })` создаёт спящую вкладку до первого клика; при превышении
  `MAX_WARM_TABS = 12` синхронно усыпляется самая старая неактивная чистая вкладка, а таймер
  раз в 5 минут усыпляет неактивные чистые вкладки старше 30 минут (история `◀ ▶` сохраняется).
  Вкладки с `isTabDirty(tabId)` (правка БЗ, маршрут, `ONLYOFFICE edit`, запись диктофона) не усыпляются.
- **Санация (`tabs-sanitize.ts`, `use-tabs-controller.ts`):** проверяет сохранённые адреса через
  `getShellValidationRouter()` (`isValidShellTabUrl`), сбрасывает все ресурсы при смене `userId` и logout.
- **Кнопка `⟳` (`shell-panel.tsx`):** обновляет только активную вкладку (`bumpReloadNonce` +
  инвалидация кэша, с диалогом при `isTabDirty`); при новой сборке портала (зелёная точка) или
  с зажатым `Shift`/`Ctrl` перезагружает весь портал.

## Правила создания вкладок и пушей (В1–В3 #1992, #2012)

- Новая вкладка создаётся вручную (`+`, средний клик, `Ctrl/Cmd/Shift+ЛКМ`, ПКМ), а также по кнопке «Открыть в новой вкладке» в шапке слайдера документа или по среднему клику / `Ctrl/Cmd/Shift+клик` по документу в мессенджере (`openOrFocusFileTab` → полноэкранная страница `/files/$fileId` без боковых реек и мягкого островка, #2012: дедупликация по `pathname` фокусирует уже открытую вкладку без дублей, средний клик открывает в фоне с именем файла, на полосе вкладок показывается иконка `FileText`).
- **Пуши чата (`openConversationFromPush`, `desktop-tabs-push.ts`):** если этот чат уже открыт
  на вкладке (даже спящей) — фокусирует её и обновляет `?thread=`/`jumpStore`; иначе если активная
  уже на `/chat*` — навигирует в ней; иначе — открывает/подменяет карточку `messenger:<id>` поверх
  текущей вкладки.
- **Внешние ссылки `nodus://open` (`openExternalPortalUrl`):** `/?cards=…` открывается поверх
  текущей вкладки, путь (`/tasks?cards=…`) — в текущей вкладке.
- **Звук (В1):** голосовые продолжают играть при смене вкладки (`GlobalVoiceMiniPlayer`),
  видео/аудио-вложения ставятся на паузу, активная запись диктофона аккуратно ставится на паузу.
