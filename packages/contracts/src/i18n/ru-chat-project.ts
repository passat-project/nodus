/**
 * Строки пространства проекта в мессенджере (#456): вкладки «Проекты», «Задачи»,
 * «Письма», общая «Лента», «Общий чат», «Папки», завершённые сущности, «Следить»
 * и режим «только чтение» / «Присоединиться».
 */
export const projectSpaceChatStrings = {
  /** Верхние вкладки мессенджера (4 рабочих потока). */
  tabProjects: 'Проекты',
  tabTasks: 'Задачи',
  tabLetters: 'Письма',
  /** Внутренние вкладки пространства проекта (`CardTabStrip`). */
  spaceTabFeed: 'Лента',
  spaceTabChannel: 'Канал',
  spaceTabGeneral: 'Общий чат',
  spaceTabFolders: 'Папки',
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
  /** Пустые состояния списков. */
  projectsEmpty: 'Вы пока не участвуете в проектах',
  projectsSearchEmpty: 'Проекты не найдены',
  selectProject: 'Выберите проект',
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
  /** Контекстное меню проекта. */
  projectMenuPin: 'Закрепить проект',
  projectMenuUnpin: 'Открепить проект',
  projectMenuMute: 'Выключить звук проекта',
  projectMenuUnmute: 'Включить звук проекта',
  /** Срочный и тихий индикаторы непрочитанных (`urgent` молния / `quiet` точка). */
  urgentUnreadHint: 'Есть срочное сообщение',
  quietUnreadHint: 'Есть тихие непрочитанные',
  /** Ошибка 409 при удалении папки с перепиской. */
  nodeHasMessagesError: 'Нельзя удалить папку — в её чате есть сообщения',
} as const;
