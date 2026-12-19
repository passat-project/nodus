/** UI-строки мессенджера: секция вынесена из ru.ts (лимит 500 строк, #91). */
import { entityMentionsChatStrings } from './ru-chat-mentions.js';
import { pollStrings } from './ru-chat-poll.js';
import { projectSpaceChatStrings } from './ru-chat-project.js';
import { systemMessageStrings } from './ru-chat-system.js';
import { voiceTranscriptStrings } from './ru-chat-voice.js';

export const chatStrings = {
  newMessage: 'Написать сообщение',
  edited: 'изменено',
  today: 'Сегодня',
  yesterday: 'Вчера',
  sent: 'отправлено',
  read: 'просмотрено',
  /** Строка просмотров над композером (#102 раунд 2, #1569, модель Битрикс24). */
  readByLabel: 'Просмотрено',
  /** Обозначение текущего пользователя в плашке «Просмотрено: Вы и ещё N» (#1569). */
  readByYou: 'Вы',
  /** «и ещё N» в строке просмотров (кликабельно → попап со всеми). */
  andMore: 'ещё',
  /** Союз в «Просмотрено: Иванов и ещё 2» (I15 — ключ, не хардкод). */
  andConjunction: 'и',
  /** ПКМ сообщения → список посмотревших (реф Telegram «Кто просмотрел»). */
  whoViewed: 'Кто просмотрел',
  /** Разделитель непрочитанных над якорем первого непрочитанного (грамматика
   *  дата-чипов, раунд 3, модель Telegram «open at first unread»). */
  unreadDivider: 'Непрочитанные сообщения',
  /** Стрелка «вниз» ленты (раунд 4, модель Telegram): непрочитанные есть —
   *  прыжок к первому непрочитанному, нет — в конец. */
  scrollToUnread: 'К первому непрочитанному',
  /** Стрелка навигации к ближайшему непрочитанному обсуждению канала (#1297). */
  scrollToUnreadThread: 'К ближайшему непрочитанному обсуждению',
  /** Кнопка наблюдения за трэдом в шапке окна треда (раунд 3: уведомления и
   *  счётчик трэда — только наблюдателям; модель Bitrix24 «следить»). */
  watchThread: 'Следить',
  unwatchThread: 'Перестать следить',
  /** Точка «есть новые» на счётчике ответов поста (aria). */
  threadUnreadHint: 'Новые ответы',
  /** Печать в треде — индикатор шапки окна треда (раунд 3). */
  typingThread: 'печатает в обсуждении…',
  /** Превалидация лимита текста в композере (раунд 3): лимит 4000 — спека. */
  messageLimitHint: 'Сообщение слишком длинное — максимум 4000 символов',
  messageLimitCounter: 'символов',
  /** Realtime (#104): индикатор набора в подзаголовке беседы. */
  typing: 'печатает…',
  /** Статус собеседника в direct-беседе (WS presence). */
  offline: 'не в сети',
  /** «Отошёл» — присутствие без ввода 5 мин (#772; модель внимания ADR-0038). */
  away: 'отошёл',
  download: 'Скачать',
  attachFile: 'Прикрепить файл',
  emoji: 'Эмодзи',
  /** Реакции (#124): имя ховер-кнопки у пузыря (тултип и aria-label). */
  addReaction: 'Поставить реакцию',
  /** (#124): кнопка попапа — полная сетка эмодзи за быстрым рядом (реф Битрикс24). */
  moreReactions: 'Больше реакций',
  /** Попап оболочки: пустое сообщение — вложение. */
  notificationEmpty: '(вложение)',
  /** (#130): панель эмодзи композера. */
  emojiSearch: 'Поиск эмодзи',
  emojiLoading: 'Загрузка…',
  emojiNothingFound: 'Ничего не найдено',
  emojiRecent: 'Недавние',
  emojiSearchResults: 'Результаты поиска',
  emojiGroupSmileys: 'Смайлы и эмоции',
  emojiGroupPeople: 'Люди и жесты',
  emojiGroupNature: 'Животные и природа',
  emojiGroupFood: 'Еда и напитки',
  emojiGroupActivity: 'Занятия',
  emojiGroupTravel: 'Путешествия',
  emojiGroupObjects: 'Объекты',
  emojiGroupSymbols: 'Символы',
  emojiGroupFlags: 'Флаги',
  voice: 'Голосовое сообщение',
  convMenuViewLater: 'Посмотреть позже',
  convMenuPin: 'Закрепить',
  convMenuUnpin: 'Открепить',
  convMenuMute: 'Выключить звук',
  convMenuUnmute: 'Включить звук',
  convMenuHide: 'Скрыть',
  /** Выход из группового чата или канала (#1687). */
  leaveChat: 'Покинуть чат',
  leaveChannel: 'Покинуть канал',
  leaveChatConfirmTitle: 'Покинуть чат?',
  leaveChannelConfirmTitle: 'Покинуть канал?',
  leaveChatConfirmBody:
    'Вы перестанете получать сообщения и видеть этот чат в списке. Вернуться можно только по приглашению.',
  leaveChannelConfirmBody:
    'Вы перестанете получать сообщения и видеть этот канал в списке. Вернуться можно только по приглашению.',
  leaveChatOwnerHint: 'Права владельца автоматически перейдут другому участнику.',
  leaveChatSuccess: 'Вы покинули чат',
  leaveChannelSuccess: 'Вы покинули канал',
  /** Полное удаление чата администратором (#1688) — спрятано в панели «О чате». */
  adminDeleteChat: 'Удалить чат полностью',
  adminDeleteChannel: 'Удалить канал полностью',
  adminDeleteConfirmTitle: 'Удалить чат полностью?',
  adminDeleteChannelConfirmTitle: 'Удалить канал полностью?',
  adminDeleteConfirmBody:
    'Все сообщения, обсуждения, ссылки и история этого чата будут безвозвратно удалены у всех участников. Восстановить чат невозможно.',
  adminDeleteChannelConfirmBody:
    'Все посты, обсуждения, ссылки и история этого канала будут безвозвратно удалены у всех участников. Восстановить канал невозможно.',
  adminDeleteConfirmAck: 'Я понимаю, что чат будет удалён безвозвратно у всех участников',
  adminDeleteChannelConfirmAck: 'Я понимаю, что канал будет удалён безвозвратно у всех участников',
  adminDeleteSubmit: 'Удалить навсегда',
  adminDeleteSuccess: 'Чат удалён полностью',
  adminDeleteChannelSuccess: 'Канал удалён полностью',
  /** Панель вложений (#1093): элемент из ответа в обсуждении поста. */
  vaultInThread: 'в обсуждении',
  /** Скрытая беседа (#1092): метка строки в поиске и подсказка после скрытия. */
  convHiddenMark: 'Скрыт — откройте, чтобы вернуть в список',
  convHiddenToast: 'Чат скрыт. Он вернётся при новом сообщении, найти его можно через поиск',
  convHiddenUndo: 'Отменить',
  photoPrev: 'Предыдущее фото',
  photoNext: 'Следующее фото',
  /** Сквозная медиа-галерея чата (#1465): стрелки и меню действий (модель Telegram). */
  mediaPrev: 'Предыдущее медиа',
  mediaNext: 'Следующее медиа',
  mediaActions: 'Действия с медиа',
  mediaGoToMessage: 'Перейти к сообщению',
  mediaSaveAs: 'Сохранить как',
  mediaCopyImage: 'Копировать картинку',
  mediaCopyImageDone: 'Картинка скопирована',
  mediaCopyImageFailed: 'Не удалось скопировать картинку',
  /** Лайтбокс (#221): индикация загрузки оригинала поверх миниатюры. */
  lightboxLoading: 'Загружается оригинал',
  lightboxLoadError: 'Не удалось загрузить оригинал',
  lightboxRetry: 'Повторить',
  aboutChat: 'О чате',
  aboutChannel: 'О канале',
  aboutProject: 'О проекте',
  unreadHint: 'непрочитанных',
  channelOfProject: 'Канал проекта',
  /** Канал вне проекта (новости компании и т.п.) — подзаголовок строки. */
  channelGeneric: 'Канал',
  /** Гейт композера ленты канала: нет права post (обсуждение — в тредах). */
  composerNoPostRights: 'Публикация в канал — по правам доступа; обсуждение открыто в тредах',
  /** Секция людей в поиске мессенджера (модель Битрикс24): начать чат с любым
   *  сотрудником, даже если беседы ещё не было (find-or-create direct). */
  searchPeopleSection: 'Сотрудники',
  searchPeopleAll: 'Все сотрудники',
  searchPeopleHint: 'Написать',
  /** Секция найденных групповых чатов и каналов при поиске (#1589). */
  searchGroupsSection: 'Беседы',
  /** Пустой поиск сотрудников (режим фокуса/поиска, #1589). */
  searchPeopleEmpty: 'Сотрудники не найдены',
  /** Пустой результат общего поиска во вкладке «Чаты» (#1589). */
  searchConversationsEmpty: 'Ничего не найдено',
  /** Заголовок системного общего чата компании (#1590). */
  companyGeneralTitle: 'Общий чат',
  /** Заголовок системного канала новостей компании (#1590). */
  companyNewsTitle: 'Новости компании',
  /** Секция общих бесед в поиске мессенджера (#1196): группы, каналы и
   *  обсуждения, в которых состоит найденный сотрудник. */
  searchMemberChatsSection: 'Участвует в беседах',
  channel: 'Канал',
  groupChat: 'Групповой чат',
  /** Название задачи из сообщения без текста (только вложения). */
  toTaskUntitled: 'Задача из сообщения',
  /** Описание задачи из сообщения (#863): шапка, цитата и ссылка-связка. */
  toTaskDescriptionHeader: 'Задача создана на основе сообщения:',
  toTaskSourceLink: 'Сообщение в чате:',
  markResultDone: 'Сообщение отмечено результатом задачи',
  discussion: 'Обсуждение',
  repliesOne: 'ответ',
  repliesFew: 'ответа',
  repliesMany: 'ответов',
  toThread: 'Обсудить',
  /** Тумблер треда в открытом состоянии: полоса поста ведёт ОБРАТНО к ленте
   *  (вердикт владельца 25.11.2026, #1061). */
  collapseThread: 'Свернуть',
  newPostPlaceholder: 'Написать в канал',
  replyPlaceholder: 'Ответить в обсуждении',
  backToFeed: 'К ленте',
  feedEmpty: 'В канале пока нет сообщений',
  directEmpty: 'Сообщений пока нет — напишите первое',
  directUnavailable: 'Сотрудник деактивирован — новой переписки нет',
  notes: 'Избранное',
  tabSettings: 'Настройка',
  settingsAppearance: 'Оформление',
  alignTitle: 'Выравнивание сообщений',
  alignBoth: 'По обе стороны',
  alignOne: 'С одной стороны',
  alignHint:
    'Своё сообщение можно держать напротив собеседника (классика) или вместе с ним с одной стороны — как удобнее читать.',
  wallpaperTitle: 'Фон чата',
  wallpaperHint: 'Действует только для вас во всех чатах, обсуждениях задач и тредах.',
  wallpaperDefaultName: 'Стандартный',
  wallpaperCustomUpload: 'Своя картинка',
  wallpaperCustomReplace: 'Заменить',
  wallpaperCustomRemove: 'Удалить',
  wallpaperCustomError: 'Не удалось загрузить изображение. Выберите PNG, JPG или WebP.',
  wallpaperPreviewToday: 'Сегодня',
  wallpaperPreviewColleague: 'Алексей Морозов',
  wallpaperPreviewMsg1: 'Посмотри, пожалуйста, обновлённый раздел КЖ по корпусу Б.',
  wallpaperPreviewMsg2: 'Прикрепил схему узлов — нужно согласовать до 16:00.',
  wallpaperPreviewJournal: 'Елена Смирнова · добавила файл «Узлы_КЖ_v3.pdf»',
  wallpaperPreviewMine: 'Принял, уже открываю чертёж. Через 15 минут дам ответ в тред!',
  wallpaperPreviewComposer: 'Написать сообщение',
  selectConversation: 'Выберите, кому хотели бы написать',
  membersCountOne: 'участник',
  membersCountFew: 'участника',
  membersCountMany: 'участников',
  tabChats: 'Чаты',
  tabProjects: projectSpaceChatStrings.tabProjects,
  tabTaskChats: 'Задачи',
  taskChat: 'Чат задачи',
  readOnlyChat: 'Чат доступен только для чтения — вы решающий по шагу',
  letterChat: 'Чат письма',
  openTask: 'Открыть задачу',
  openProject: 'Открыть проект',
  openLetter: 'Открыть письмо',
  taskChatsEmpty: 'Нет активных обсуждений задач',
  filesMedia: 'Файлы и медиа',
  links: 'Ссылки',
  panelTitle: 'Панель беседы',
  // Витрина беседы (#211): категории-окна (ревизия 05.10, модель Telegram).
  vaultImages: 'Картинки',
  vaultVideos: 'Видео',
  vaultAudios: 'Аудио',
  vaultFiles: 'Файлы',
  vaultLinks: 'Ссылки',
  vaultImagesEmpty: 'В беседе пока нет картинок',
  vaultVideosEmpty: 'В беседе пока нет видео',
  vaultAudiosEmpty: 'В беседе пока нет аудио',
  vaultFilesEmpty: 'В беседе пока нет файлов',
  vaultLinksEmpty: 'В беседе пока нет ссылок',
  vaultOpenCategory: 'Открыть категорию',
  /** Видео-плитка (#250): play на постере открывает кинозал; отказ на
   *  неподдержанном коде живёт в кинозале, не в ленте. */
  videoPlay: 'Смотреть видео',
  videoUnsupported: 'Не удалось воспроизвести —',
  // Профиль чата (ревизия 05.10): большой аватар, действия, категории.
  profileSound: 'Звук',
  // Источники «Избранного» (Ф3, реф Telegram Saved).
  vaultSources: 'Избранное по чатам',
  vaultSourcesEmpty: 'Здесь появится избранное из чатов',
  vaultSourceOpen: 'Показать избранное из этого чата',
  vaultBackToAll: 'Всё избранное',
  copied: 'Скопировано',
  actionSoon: 'Появится с запуском сервера сообщений',
  attachPhoto: 'Фото или видео',
  attachDocument: 'Файл',
  attachPoll: 'Опрос',
  pollSoon: 'Опросы появятся позже',
  // Голосовые сообщения (#1172): запись, воспроизведение, мини-плеер, ошибки.
  voiceRecordStart: 'Записать голосовое сообщение',
  voiceRecordPause: 'Поставить запись на паузу',
  voiceRecordResume: 'Продолжить запись',
  voiceRecordDelete: 'Удалить запись',
  voiceRecordSend: 'Отправить голосовое',
  voicePreviewPlay: 'Прослушать запись',
  voicePreviewPause: 'Пауза предпрослушивания',
  voicePlay: 'Воспроизвести голосовое',
  voicePause: 'Пауза',
  voiceSpeed: 'Скорость воспроизведения',
  voiceScrubber: 'Позиция воспроизведения',
  voiceUnlistened: 'Не прослушано',
  voiceLoadError: 'Не удалось загрузить аудио',
  voiceMicDenied: 'Нет доступа к микрофону — разрешите доступ в настройках браузера',
  voiceMicNotFound: 'Микрофон не найден — подключите устройство записи',
  voiceMicUnsupported: 'Запись голоса не поддерживается в этом браузере',
  voiceMicError: 'Не удалось начать запись с микрофона',
  voiceTooShort: 'Запись слишком короткая — удерживайте речь дольше секунды',
  voiceMaxDuration: 'Достигнут лимит 10 минут — запись поставлена на паузу',
  voiceMaxDurationAssistant: 'Достигнут лимит 5 минут — запись поставлена на паузу',
  voiceUploading: 'Отправляем голосовое…',
  voiceMiniPlayerLabel: 'Активное голосовое сообщение',
  voiceMiniPlayerPrev: 'Предыдущее голосовое',
  voiceMiniPlayerNext: 'Следующее голосовое',
  voiceMiniPlayerJump: 'Перейти к сообщению',
  voiceMiniPlayerClose: 'Закрыть плеер',
  // Мобильная запись по удержанию (#1301): слайдер «влево — отмена», чип «вверх — замок».
  voiceHoldCancelSlide: 'Влево для отмены',
  voiceHoldLock: 'Замок',
  voiceHoldReleaseCancel: 'Отпустите — отменить',
  voiceHoldHint: 'Удерживайте кнопку микрофона для записи',
  // Голосовой ввод с распознаванием (#1300): действие в строке записи и ошибка.
  voiceTranscribe: 'Распознать',
  voiceRecognizing: 'Распознаём запись…',
  voiceTranscribeError: 'Не удалось распознать речь — попробуйте ещё раз',
  quoteBubble: 'Цитировать выделенное',
  // Автопрогрузка истории (#307, модель Telegram).
  historyLoading: 'Загружаем историю',
  historyStart: 'Начало истории',
  attachTooLarge: 'Файл больше 100 МБ — выберите меньший',
  attachTooMany: 'Не больше 20 файлов в одном сообщении',
  uploadFailed: 'Не удалось загрузить файл',
  uploadRetry: 'Повторить',
  uploadCancel: 'Отменить загрузку',
  uploadRemove: 'Убрать из сообщения',
  dropToAttach: 'Отпустите, чтобы прикрепить',
  // Окно отправки вложений (#144).
  attachSelected: 'Выбрано:',
  fileOne: 'файл',
  fileFew: 'файла',
  fileMany: 'файлов',
  attachCaption: 'Добавить подпись',
  attachSend: 'Отправить',
  attachReorder: 'Перетащите, чтобы изменить порядок',
  attachViewImage: 'Открыть изображение',
  attachWaitUpload: 'Дождитесь завершения загрузки',
  // Вторая фаза после приёма тела (#717): сервер стримит файл в хранилище.
  attachProcessing: 'Обработка…',
  attachWaitProcessing: 'Файл обрабатывается…',
  // Режим правки окна (#188): редактирование сообщения с вложениями.
  editTitle: 'Изменение сообщения',
  attachRowMenu: 'Действия с вложением',
  attachMenuReplace: 'Заменить вложение',
  attachMenuRename: 'Переименовать файл',
  attachRenameField: 'Имя файла',
  attachRenameApply: 'Применить имя',
  selectOne: 'Отметить',
  deselectOne: 'Снять отметку',
  draftLabel: 'Черновик',
  createChat: 'Создать чат или канал',
  createGroupChat: 'Групповой чат',
  createChannel: 'Канал',
  participants: 'Участники',
  participantsHint: 'Добавьте человека или целый отдел',
  addParticipant: 'Добавить',
  participantSearch: 'Поиск сотрудника',
  chatSettingsSection: 'Настройки чата',
  chatTypeLabel: 'Тип чата',
  chatTypeClosed: 'Закрытый',
  chatTypeClosedHint:
    'Чат не виден в общем списке чатов; участников можно только добавить. Подходит для обсуждения важных проектов и внутренней работы команды.',
  channelOpenHint:
    'Канал всегда открытый: его можно найти в общем списке и вступить любому сотруднику.',
  chatTypeOpen: 'Открытый',
  chatTypeOpenHint:
    'Чат можно найти в общем списке, вступить в него может любой желающий. Подходит для взаимодействия между командами и адаптации новых сотрудников.',
  descriptionLabel: 'Описание',
  descriptionPlaceholder: 'Напишите, для чего создан чат и что в нём будет обсуждаться',
  permissionsSection: 'Права доступа',
  ownerLabel: 'Владелец',
  moderatorsLabel: 'Модераторы',
  addModerator: 'Добавить модератора',
  permAddMembers: 'Кто может добавлять участников в чат',
  permRemoveMembers: 'Кто может исключать участников из чата',
  permChangeInfo: 'Кто может менять оформление',
  permPost: 'Кто может отправлять сообщения в чат',
  permManageSettings: 'Кто может менять настройки чата',
  roleMember: 'Все участники',
  roleAdmin: 'Владелец и модераторы',
  roleOwner: 'Только владелец',
  createSubmit: 'Создать чат',
  chatTitlePlaceholder: 'Введите название чата',
  removeParticipant: 'Убрать участника',
  /** #186: переименование кликом, аватар в топбаре, участники. */
  renameTitle: 'Переименовать беседу',
  titleSaveHint: 'Enter — сохранить, Esc — отменить',
  membersPanelTitle: 'Участники',
  membersBack: 'Вернуться к панели беседы',
  membersSearchPlaceholder: 'Поиск участников',
  membersEmpty: 'Никого не найдено',
  membersAddMore: 'Добавить участников',
  /** Главная кнопка окна добавления (#1084): число выбранных. */
  membersAddCount: (count: number): string => `Добавить (${count})`,
  membersLimitReached: 'В беседе уже максимум участников (200)',
  memberMenu: 'Действия с участником',
  /** #728: аватар автора в ленте и строка участника открывают карточку
   *  сотрудника с личным диалогом (аватар «своей» строки — не кнопка:
   *  свой профиль открывается из топбара). */
  openEmployeeCard: 'Открыть карточку сотрудника',
  memberMakeAdmin: 'Назначить модератором',
  memberDemoteAdmin: 'Снять модератора',
  memberRemove: 'Удалить из беседы',
  memberRemoved: 'Участник удалён',
  roleChipOwner: 'Владелец',
  roleChipAdmin: 'Модератор',
  membersAdded: 'Участники добавлены',
  quoteFragment: 'Цитировать фрагмент',
  /** #729: ярлык «Ответить» сбоку от пузыря — доступное имя кнопки
   *  (aria-label). Видимая подпись — ui.chat.menu.reply (одно действие —
   *  одна строка), тултипа нет: слово и так на экране. */
  replyToMessage: 'Ответить на сообщение',
  editBanner: 'Редактирование сообщения',
  messageOne: 'сообщение',
  messageFew: 'сообщения',
  messageMany: 'сообщений',
  deletedPlaceholder: 'Сообщение удалено',
  deletedByYou: 'Вы удалили это сообщение',
  deleteTitle: 'Удалить сообщение?',
  deleteNoTrace: 'На сообщение нет ответов — оно исчезнет бесследно.',
  deleteTraced: 'На сообщение есть ответы — вместо него останется пометка «Сообщение удалено».',
  deleteManyHint:
    'Сообщения с ответами останутся с пометкой «Сообщение удалено», остальные исчезнут бесследно.',
  deleteConfirm: 'Удалить',
  deleteFromFavoritesConfirm: 'Удалить из «Избранного»',
  notesTracelessHint: 'Свои записи «Избранного» удаляются бесследно.',
  unfavoriteHint:
    'Карточки исчезнут только из витрины «Избранного»; исходные сообщения в чатах не изменятся.',
  mixedDeleteHint:
    'Свои записи будут удалены бесследно, карточки — сняты с избранного; исходные сообщения в чатах не изменятся.',
  pinnedBarLabel: 'Закреплённое сообщение',
  pinPrev: 'Предыдущий закреп',
  pinNext: 'Следующий закреп',
  unpin: 'Открепить',
  unpinTitle: 'Открепить сообщение?',
  unpinHint: 'Сообщение останется в ленте и в истории — уйдёт только из закреплённых.',
  pinnedSection: 'Закреплённые',
  pinGoTo: 'Перейти к сообщению',
  selectedPrefix: 'Выбрано',
  selectionLimit: 'Максимум 100 сообщений',
  clearSelection: 'Отменить выбор',
  copySelected: 'Скопировать как текст',
  forwardSelected: 'Переслать выделенные',
  deleteSelected: 'Удалить выделенные',
  forwardTitle: 'Пересылка',
  forwardSearchPlaceholder: 'Поиск беседы',
  forwardThreadSearchPlaceholder: 'Поиск по постам',
  forwardToFeed: 'В ленту — новым постом',
  forwardRecentThreads: 'Недавние обсуждения',
  forwardChannelStep: 'Куда поместить',
  forwardBack: 'К беседам',
  forwardFrom: 'От',
  forwardDone: 'Переслано',
  forwardEmpty: 'Ничего не найдено',
  forwardDescription:
    'Выберите получателя: одну беседу; канал — с выбором места (лента или обсуждение).',
  filterAll: 'Все',
  filterChats: 'Чаты',
  filterTasks: 'Чаты задач',
  filterLetters: 'Чаты писем',
  filterChannels: 'Каналы',
  forwardedFrom: 'Переслано от',
  jumpNotFound: 'Сообщение недоступно',
  quotePhoto: 'Фото',
  quoteVideo: 'Видео',
  quoteFile: 'Файл',
  menu: {
    reply: 'Ответить',
    copy: 'Копировать',
    edit: 'Редактировать',
    forward: 'Переслать',
    createTask: 'Создать задачу',
    markResult: 'Отметить как результат',
    pin: 'Закрепить',
    copyLink: 'Копировать ссылку',
    favorite: 'В избранное',
    select: 'Выбрать',
    delete: 'Удалить',
  },
  // Стикеры (#143): панель с вкладками, паки, дистрибуция «из чата».
  stickerTab: 'Стикеры',
  /** Плашка-подсказка при вводе соло-эмодзи (#294, канон Telegram). */
  stickerSuggestLabel: 'Подсказки стикеров',
  stickerPreview: 'Стикер',
  emojiTab: 'Эмодзи',
  stickerEmpty: 'Пока нет ни одного стикера — создайте пак',
  stickerEmptyHint: 'WebP, PNG или JPEG до 512 КБ, сторона 512; WebM без звука до 256 КБ',
  stickerLoading: 'Загрузка…',
  stickerCreatePack: 'Создать пак',
  stickerPackTitle: 'Название пака',
  stickerPackTitlePlaceholder: 'Например: Мемы отдела',
  stickerCorporatePack: 'Корпоративный пак',
  stickerCorporateHint: 'Виден всем сотрудникам; управляет администратор',
  stickerPersonalHint: 'Виден вам; коллеги добавят его, увидев в чате',
  stickerPickFiles: 'Выбрать файлы',
  stickerEmojiStep: 'Эмодзи для каждого стикера',
  stickerEmojiHint: 'Ставьте 1–3 эмодзи — по ним стикеры находят и предлагают',
  stickerEmojiMissing: 'Назначьте эмодзи каждому стикеру',
  stickerUpload: 'Загрузить',
  stickerAddToPack: 'Добавить стикеры',
  stickerPackMenu: 'Действия с паком',
  stickerRename: 'Переименовать',
  stickerDeletePack: 'Удалить пак',
  stickerDeletePackHint: 'Пак исчезнет у всех; отправленные сообщения сохранятся',
  stickerDeleteForMe: 'Убрать из моих',
  stickerTooLarge: 'Файл больше лимита: 512 КБ (WebP/PNG/JPEG) или 256 КБ (WebM)',
  stickerBadFormat: 'Поддерживаются WebP, PNG, JPEG и WebM без звука',
  stickerTooLong: 'WebM дольше 3 секунд не поддерживается',
  stickerPackCreated: 'Пак стикеров создан',
  /** Деградация без бэкенда (#143 Ф1→Ф2): живой chat-API без стикерного
   *  модуля отвечает 404 — вкладка честно объясняет, а не выглядит мёртвой. */
  stickerServerPending: 'Стикеры появятся после обновления сервера — интерфейс готов',
  /** Вкладка «Недавние» паков (модель Битрикс24: обложки паков рядом). */
  stickerRecentTab: 'Недавние',
  stickerPackEmpty: 'В паке пока нет стикеров',
  stickerAddEmoji: 'Выбрать эмодзи',
  stickerRemoveFromPack: 'Убрать из пака',
  stickerRemoveHint: 'Убрать из пака — правый клик',
  stickerEmojiPaletteClose: 'Закрыть палитру',
  /** Окно пака из чата (ревизия по битрикс-референсу, 30.09). */
  stickerSendToChat: 'Отправить в чат',
  stickerRemoveFromSet: 'Удалить из набора',
  stickerAddToSelf: 'Добавить себе',
  stickerPackAdded: 'Набор добавлен',
  stickerPackGone: 'Пак удалён или недоступен',
  // Избранное (#171, ревизия 04.10): личные закладки-ссылки, витрина
  // «Избранного» (диалог с собой), метки = личные эмодзи-реакции.
  /** Пункт меню/кнопка при снятой звезде. */
  unfavorite: 'Убрать из избранного',
  favoriteAdded: 'Добавлено в избранное',
  /** aria индикатора-звезды на пузыре (личная закладка). */
  favoriteBadge: 'В избранном',
  /** Вкладка панели беседы (битриксовская витрина звезд этого чата). */
  favoritesTab: 'Избранное',
  favoritesTabFiles: 'Файлы и ссылки',
  favoritesEmpty: 'В этом чате пока нет избранного',
  /** Кнопка в шапке окна избранного панели беседы: переход в общий чат «Избранное». */
  favoritesOpenInNotes: 'Открыть в «Избранном»',
  /** Чип сброса фильтра по личным меткам в окне избранного панели беседы. */
  favoritesFilterAll: 'Все',
  /** Кнопка открытия пикера личных эмодзи-меток на карточке в панели беседы. */
  favoritesAddLabel: 'Метка',
  /** Пункт ПКМ-меню карточки: прыжок к оригиналу (jump + вспышка). */
  showInChat: 'Показать в чате',
  /** Подпись чата-источника на карточке: «из <название>». */
  favoriteFrom: 'из',
  /** Команда мультиселекта: звезда на цепочку выделенных. */
  favoriteSelected: 'В избранное',
  /** Команда мультиселекта окна-источника (#237): батч «снять звёзды». */
  unfavoriteSelected: 'Убрать выбранные из избранного',
  /** Фильтры поиска витрины «Избранного» (пара чипов у строки поиска). */
  notesFilterNotes: 'Записи',
  notesFilterFavorites: 'Избранное',
  /** Подзаголовок «Избранного» в пикере пересылки: выбор = автозвезда. */
  forwardFavoritesHint: 'Сообщения добавятся в ваше «Избранное»',
  notesEmpty: 'Здесь появятся ваши записи и избранное',
  notesComposerPlaceholder: 'Написать запись',
  /** Личные эмодзи-метки (панель на карточке, мультивыбор). */
  favoriteLabelsTitle: 'Метки',
  favoriteLabelLimit: 'Не больше 20 меток',
  /** Надгробие карточки избранного (оригинал удалён, #163). */
  favoriteTombstone: 'Сообщение удалено',
  /** Кнопка-лупа поиска в шапке беседы (все чаты, канон Telegram). */
  searchMessages: 'Поиск',
  searchPlaceholder: 'Поиск',
  /** Поиск сообщений открытого чата (#956): это НЕ поиск по избранному. */
  searchMessagesPlaceholder: 'Поиск по сообщениям',
  searchMinChars: 'Введите минимум 2 символа',
  searchLoading: 'Ищем сообщения…',
  searchUnknownAuthor: 'Сотрудник',
  searchClear: 'Очистить',
  searchFilters: 'Фильтры',
  searchHint: 'Введите запрос — выдача появится здесь',
  searchNoResults: 'Ничего не найдено',
  searchLabelsEmpty: 'Меток пока нет — ставьте их звёздочкой на сообщения в «Избранном»',
  /** Вложения в строках поиска — словами, не рендером (реф Битрикс24). */
  searchAttachImage: 'Картинка',
  searchAttachVideo: 'Видео',
  searchAttachFile: 'Документ',
  searchAttachSticker: 'Стикер',
  /** @упоминания (#176): автокомплит композера и правка чипа. */
  mentionAutocompleteEmpty: 'Никого не найдено',
  mentionNotInConversation: 'не в беседе',
  /** Упоминание «Все» (#224): пинг всем участникам беседы. */
  mentionAllLabel: 'Все',
  mentionAllNote: 'уведомить всех участников',
  mentionEditText: 'Текст упоминания',
  mentionApply: 'Применить',
  mentionCancel: 'Отмена',
  mentionRemove: 'Удалить упоминание',
  /** Превью ссылок (#212): карточка-цитата первой ссылки сообщения. */
  linkPreviewOpen: 'Открыть ссылку',
  /** Блок перехода задачи в ленте (#380): причина и итог окна перехода. */
  transitionBlock: {
    arrow: '→',
    resultUpdated: 'Итог обновлён',
    files: ['файл', 'файла', 'файлов'],
    messages: ['сообщение', 'сообщения', 'сообщений'],
    reasonFallback: 'Причина',
    /** Блок действия без смены статуса (#633). */
    action: 'Действие',
    /** Сворачивание пачки прочитанных системных логов в ленте. */
    systemCollapse: {
      events: ['системное событие', 'системных события', 'системных событий'],
      collapse: 'Свернуть',
    },
  },
  /** Блок отметки сбора (#434): сдача/возврат результата участника. */
  pressBlock: {
    submitted: 'сдал результат',
    returned: 'вернул на доработку',
    returnedPeople: ['сотрудник', 'сотрудника', 'сотрудников'],
    reason: 'Причина',
    progress: 'Прогресс',
  },
  /** Приглашение упомянутого не-участника в наблюдатели (#440). */
  mentionInvite: {
    prefix: 'Добавить',
    suffix: 'в наблюдатели?',
    add: 'Добавить',
    dismiss: 'Нет',
    close: 'Скрыть подсказку',
    addedToast: 'Добавлено в наблюдатели',
    noRightsTask:
      'Уведомление не отправлено: попросите постановщика или ответственного добавить в наблюдатели',
    noRightsLetter:
      'Уведомление не отправлено: попросите адресата, исполнителя или канцелярию добавить в наблюдатели',
    secretProjectError: 'Сотрудник не состоит в секретном проекте задачи',
    lockedError: 'Состав наблюдателей закреплён — добавьте в карточке с указанием причины',
    partialError: 'Не всех сотрудников удалось добавить в наблюдатели',
  },
  /** Опросы в чатах (#1121): окно создания, карточка, голосование, Excel. */
  poll: pollStrings,
  /** Транскрибация голосовых сообщений (#1241): раскрытие, статусы, копирование, повтор. */
  voiceTranscript: voiceTranscriptStrings,
  /** Пространство проекта в мессенджере (#456): вкладки, «Лента», «Папки», завершённые. */
  projectSpace: projectSpaceChatStrings,
  /** Прямые упоминания сущностей (`++`/`@@`, окно «Ссылка`) и «Обратные ссылки» (#1395). */
  entityMentions: entityMentionsChatStrings,
  /** Системные строки чатов (`kind: 'system'`, #733, #313). */
  systemMessage: systemMessageStrings,
} as const;
