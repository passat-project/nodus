/**
 * Русские UI-строки мобильной версии и устанавливаемого PWA (#1283).
 * Вынесены в отдельный словарь-файл (I5, I15: никаких хард-строк в компонентах).
 */
export const mobileStrings = {
  /** Нижняя панель навигации (4 пункта в зоне большого пальца: Задачи · Письма · Чаты · Меню). */
  nav: {
    ariaLabel: 'Основная навигация',
    home: 'Главная',
    tasks: 'Задачи',
    letters: 'Письма',
    chat: 'Чаты',
    menu: 'Меню',
  },
  /** Мобильное меню (5-я вкладка). */
  menu: {
    title: 'Меню',
    openProfile: 'Открыть профиль',
    sectionWork: 'Работа и компания',
    sectionApp: 'Приложение',
    projects: 'Проекты',
    kb: 'База знаний',
    employees: 'Сотрудники',
    absences: 'Отсутствия',
    crm: 'Контрагенты',
    assistant: 'ИИ-ассистент',
    darkTheme: 'Тёмная тема',
    whatsNew: 'Что нового',
    installApp: 'Установить на телефон',
    installAppHint: 'Иконка на экране без адресной строки',
    logout: 'Выйти',
  },
  /** Установка PWA (Android / iOS). */
  pwa: {
    bannerTitle: 'Установите Nodus на телефон',
    bannerSubtitle: 'Быстрый запуск с экрана без адресной строки',
    installAction: 'Установить',
    dismiss: 'Скрыть',
    iosDialogTitle: 'Установка Nodus на iPhone',
    iosDialogSubtitle:
      'Добавьте портал на экран «Домой» в Safari — откроется как отдельное приложение.',
    iosStep1: 'Нажмите кнопку «Поделиться» в нижней панели Safari.',
    iosStep2: 'Прокрутите список вниз и выберите «На экран „Домой“».',
    iosStep3: 'Убедитесь, что включён режим веб-приложения, и нажмите «Добавить».',
    iosUnderstood: 'Понятно',
    installedToast: 'Nodus установлен на устройство',
  },
  /** Заглушка для тяжёлых десктопных конструкторов и админки. */
  desktopOnly: {
    title: 'Этот раздел удобнее открыть на компьютере',
    description:
      'Конструкторы схем, атрибуты, права доступа и администрирование портала рассчитаны на широкий экран компьютера.',
    copyLink: 'Скопировать ссылку',
    goHome: 'К чатам',
    goEmployees: 'К списку сотрудников',
  },
  /** Мобильный мессенджер (камера, шторки действий, навигация). */
  chat: {
    backToList: 'К списку бесед',
    takePhoto: 'Сделать фото',
    photoOrVideo: 'Фото или видео',
    attachFile: 'Файл',
    createPoll: 'Опрос',
    messageActions: 'Действия с сообщением',
    conversationActions: 'Действия с беседой',
    openEntity: 'Карточка',
    info: 'О беседе',
    moreActions: 'Ещё действия',
    newChatTitle: 'Новый чат',
  },
  /** Мобильные карточки сущностей (вкладки, действия, контакты). */
  card: {
    taskTabDetails: 'Задача',
    taskTabChat: 'Чат',
    taskTabBranch: 'Подзадачи',
    taskTabAbout: 'О задаче',
    letterTabBody: 'Письмо',
    letterTabDetails: 'Реквизиты',
    letterTabChat: 'Чат',
    letterTabHistory: 'История',
    employeeTabProfile: 'Профиль',
    employeeTabChat: 'Чат',
    employeeTabTasks: 'Задачи',
    employeeTabProjects: 'Проекты',
    counterpartyTabRequisites: 'Реквизиты',
    counterpartyTabContacts: 'Контакты',
    counterpartyTabLetters: 'Письма',
    counterpartyTabProjects: 'Проекты',
    call: 'Позвонить',
    writeEmail: 'Написать на почту',
    writeMessage: 'Написать',
    moreProcessActions: 'Ещё действия',
    openTaskChat: 'Чат задачи',
  },
  /** Мобильное чтение Базы знаний. */
  kb: {
    sections: 'Разделы',
    outline: 'Оглавление',
    chooseArticle: 'Выберите статью в дереве разделов',
  },
  /** Мобильные отсутствия. */
  absences: {
    awayNow: 'Сейчас отсутствуют',
    upcoming: 'Ближайшие отсутствия',
    empty: 'В выбранном периоде отсутствий нет',
  },
  /** Адаптивная шторка (Bottom Sheet) и мобильные пикеры. */
  sheet: {
    dragHandleLabel: 'Закрыть панель',
    filtersTitle: 'Фильтры',
    filtersPresetsTitle: 'Быстрые фильтры',
    filtersDone: 'Готово',
    filtersBack: 'К фильтрам',
    pickDateTitle: 'Выбор даты',
    taskTypeTitle: 'Тип задачи',
    taskRoleTitle: 'Показать задачи',
    taskActionsTitle: 'Действия с задачей',
    letterActionsTitle: 'Действия с письмом',
    employeeActionsTitle: 'Действия с сотрудником',
    portfolioTitle: 'Портфели',
    priorityTitle: 'Приоритет',
    searchFiltersTitle: 'Фильтры поиска',
    dndTitle: 'Не беспокоить',
    assistantSessionsTitle: 'Диалоги с ИИ',
    assistantMemoryTitle: 'Память ИИ',
  },
} as const;
