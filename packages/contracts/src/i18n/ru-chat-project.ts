/**
 * Строки пространства проекта в мессенджере (#456, #1510): вкладка «Проекты»,
 * виртуальное пространство «Без проекта», общая «Лента», «Канал», «Общий чат»,
 * «Папки», «Задачи», «Письма», панель «О проекте», поиск по проекту и мьют проекта.
 */
export const projectSpaceChatStrings = {
  /** Верхние вкладки мессенджера (2 рабочих потока: Чаты и Проекты). */
  tabProjects: 'Проекты',
  /** Виртуальное пространство внепроектных задач и писем (#1510). */
  noProjectTitle: 'Без проекта',
  noProjectSubtitle: 'Задачи и письма вне ваших проектов',
  noProjectFeedEmptyTitle: 'Нет обсуждений вне проектов',
  noProjectFeedEmptyHint: 'Здесь появятся задачи и письма без привязки к вашим проектам',
  /** Внутренние вкладки пространства проекта (`CardTabStrip`). */
  spaceTabFeed: 'Лента',
  spaceTabChannel: 'Канал',
  spaceTabGeneral: 'Общий чат',
  spaceTabFolders: 'Папки',
  spaceTabTasks: 'Задачи',
  spaceTabLetters: 'Письма',
  spaceTabsAria: 'Разделы проекта в мессенджере',
  /** Типы бесед проекта. */
  projectChat: 'Общий чат проекта',
  projectNodeChat: 'Чат папки',
  /** Завершённые сущности и автоскрытие. */
  showClosed: 'Завершённые',
  hideClosed: 'Скрыть завершённые',
  closedTaskBadge: 'Завершена',
  closedLetterBadge: 'Завершено',
  closedProjectBadge: 'Завершён',
  /** Поиск в списке проектов и списках вкладок (без троеточий). */
  searchProjectsPlaceholder: 'Поиск проекта',
  searchTasksPlaceholder: 'Поиск задачи',
  searchLettersPlaceholder: 'Поиск письма',
  searchProjectMessagesPlaceholder: 'Поиск по проекту',
  searchInProjectHint: 'Поиск по сообщениям проекта',
  /** 1-клик фильтр непрочитанных внутри строки поиска (#1510). */
  unreadOnlyToggle: 'Только непрочитанные',
  unreadOnlyShort: 'Новые',
  unreadOnlyEmpty: 'Нет непрочитанных',
  /** Пустые состояния списков. */
  projectsEmpty: 'Вы пока не участвуете в проектах',
  projectsSearchEmpty: 'Проекты не найдены',
  selectProject: 'Выберите проект, чтобы открыть обсуждения',
  projectTasksEmpty: 'В проекте пока нет ваших задач',
  projectTasksSearchEmpty: 'Задачи не найдены',
  projectLettersEmpty: 'В проекте пока нет ваших писем',
  projectLettersSearchEmpty: 'Письма не найдены',
  lettersChatsEmpty: 'Нет активных обсуждений писем',
  /** Общая «Лента» проекта. */
  feedEmptyTitle: 'В проекте пока нет сообщений',
  feedEmptyHint: 'Напишите в Общий чат или опубликуйте запись в Канале',
  feedOpenGeneral: 'Перейти в Общий чат',
  feedOpenChannel: 'Перейти в Канал',
  feedCardMoreOne: 'Ещё {count} сообщение в обсуждении',
  feedCardMoreFew: 'Ещё {count} сообщения в обсуждении',
  feedCardMoreMany: 'Ещё {count} сообщений в обсуждении',
  feedKindChannel: 'Канал',
  feedKindGeneral: 'Общий чат',
  feedKindFolder: 'Папка',
  feedKindTask: 'Задача',
  feedKindLetter: 'Письмо',
  feedLoadOlder: 'Загрузить более ранние',
  feedScrollToUnread: 'К непрочитанному',
  /** Панель `ОБСУЖДЕНИЕ`, режим чтения и автоподключение при первом сообщении. */
  readOnlyProjectHint: 'Вы видите это обсуждение как участник проекта',
  readOnlyTaskAutoJoinHint: 'Отправьте сообщение — вы станете наблюдателем задачи',
  readOnlyLetterAutoJoinHint: 'Отправьте сообщение, чтобы присоединиться к обсуждению',
  joinDiscussion: 'Присоединиться',
  joinDiscussionFull: 'Присоединиться к обсуждению',
  joinedDiscussionToast: 'Вы присоединились к обсуждению',
  joinDiscussionError: 'Не удалось присоединиться к обсуждению',
  /** Подписка «Следить» для папок. */
  followFolder: 'Следить',
  followingFolder: 'Вы следите',
  followFolderHint: 'Показывать счётчик непрочитанных по этой папке',
  unfollowFolderHint: 'Перестать получать счётчик по этой папке',
  /** Вкладка «Папки». */
  foldersTreeAria: 'Структура папок проекта',
  foldersSelectHint: 'Выберите папку, чтобы открыть её обсуждение',
  folderEmptyTitle: 'Обсуждение папки ещё не начато',
  folderEmptyHint: 'Напишите первое сообщение — оно появится и в Ленте проекта',
  folderMessagePlaceholder: 'Написать в папку',
  /** Контекстное меню проекта и окно подтверждения полного отключения звука (#1510). */
  projectMenuPin: 'Закрепить проект',
  projectMenuUnpin: 'Открепить проект',
  projectMenuMute: 'Выключить звук проекта',
  projectMenuUnmute: 'Включить звук проекта',
  muteProjectConfirmTitle: 'Отключить звук для всего проекта?',
  muteProjectConfirmDescription:
    'Новые сообщения в Канале, Общем чате, Папках, Задачах и Письмах проекта «{name}» не будут присылать уведомления и будут отмечаться тихой точкой. Срочные сообщения с молнией всё равно дойдут.',
  muteProjectConfirmAction: 'Отключить звук',
  /** Мьют отдельной задачи/письма в шапке выдвижного обсуждения (#1510). */
  muteConversationHint: 'Отключить звук этого обсуждения',
  unmuteConversationHint: 'Включить звук этого обсуждения',
  /** Срочный и тихий индикаторы непрочитанных (`urgent` молния / `quiet` точка). */
  urgentUnreadHint: 'Есть срочное сообщение',
  quietUnreadHint: 'Есть тихие непрочитанные',
} as const;
