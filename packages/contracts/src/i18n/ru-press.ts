/** UI-строки коллективной кнопки «Кнопку жмут несколько» (#434). */
export const pressStrings = {
  task: {
    submitted: 'Сдано',
    waiting: 'Ждём',
    returned: 'Возвращено',
    excluded: 'Снято',
    withdrawn: 'Отозвано',
    submitTitle: 'Ваш результат',
    send: 'Подтвердить',
    cancel: 'Отмена',
    saved: 'Отметка сохранена',
    withdraw: 'Отозвать отметку',
    analyticsTitle: 'Статусы участников',
    participants: 'Участники',
    moreParticipants: 'Ещё',
    employee: 'Сотрудник',
    status: 'Статус',
    when: 'Когда',
    result: 'Результат',
    exportCsv: 'Выгрузить CSV',
    csvFileName: 'Отметки',
    close: 'Закрыть',
    returnSelected: 'Вернуть на доработку',
    returnReasonLabel: 'Причина возврата',
    returnReasonPlaceholder: 'Что нужно доработать',
    returnConfirm: 'Вернуть',
    returnCancel: 'Отмена',
    returnedToast: 'Результат возвращён на доработку',
    excludeSelected: 'Снять участника',
    excludeReasonLabel: 'Причина снятия',
    excludeReasonPlaceholder: 'Почему участник больше не нужен',
    excludeConfirm: 'Снять',
    excludedToast: 'Участник снят',
    selectAllPressed: 'Выбрать всех сдавших',
    returnToTitle: 'Кому вернуть',
    returnToHint: 'Остальные сохранят свои отметки — кнопку увидят только выбранные',
    deactivatedReason: 'Сотрудник деактивирован',
    quorumAfterRemovalReason: 'Кворум собран после снятия участника — нажмите кнопку',
    excludedReason: 'Снят',
    removedFromTaskReason: 'Больше не участвует в сборе',
    returnedReason: 'Возврат',
    taskNumberPrefix: 'ПП-',
    /** Короткая подпись на кнопке канбана, когда текущий пользователь уже сдал отметку и ждёт остальных (#1360). */
    kanbanPressed: 'Вы нажали',
    /** Короткая подпись на кнопке канбана, когда сбор активен, но сейчас не ход текущего пользователя (#1360). */
    kanbanWaiting: 'Ожидание',
    /** Подсказка тултипа для уже нажатой коллективной кнопки на канбане (#1360). */
    kanbanPressedHint: (name: string, pressed: number, total: number) =>
      `Вы уже нажали «${name}» (${pressed} из ${total}) — ждём остальных`,
    /** Подсказка тултипа для участника, ожидающего своей очереди в последовательном сборе (#1360). */
    kanbanQueueHint: (name: string, pressed: number, total: number) =>
      `Ожидание вашей очереди «${name}» (${pressed} из ${total})`,
    /** Подсказка тултипа для зрителя активного коллективного сбора на канбане (#1360). */
    kanbanWatchingHint: (name: string, pressed: number, total: number) =>
      `Коллективное «${name}»: ${pressed} из ${total}`,
    /** Подсказка тултипа для доступной коллективной кнопки на канбане (#1360). */
    kanbanSubmitHint: (name: string, pressed: number, total: number) =>
      `Коллективное «${name}» (${pressed} из ${total}) — нажмите, чтобы открыть карточку`,
  },
  /** Категория `letter` (#463): «Ознакомлен» и прочие коллективные кнопки
   *  письма. Тексты причин — те же формулировки, что у задачи: механика одна,
   *  различается только запись (письмо). */
  letter: {
    deactivatedReason: 'Сотрудник деактивирован',
    quorumAfterRemovalReason: 'Кворум собран после снятия участника — нажмите кнопку',
    excludedReason: 'Снят',
    returnedReason: 'Возврат',
    /** Подписи причин отказа кнопки (`details.reasons[].kind`): у письма
     *  доступны только проверки «Заполнены поля», общей выборки и формулы. */
    gateLabels: {
      fields_required: 'Не заполнены обязательные поля',
      records: 'Проверка не пройдена',
      formula: 'Формула-проверка не пройдена',
    },
  },
  automation: {
    sectionTitle: 'Кнопку жмут несколько',
    summaryOff: 'Выключено',
    summaryEmpty: 'Не настроено',
    sourcesLabel: 'Кто жмёт',
    addSource: 'Добавить источник',
    addEmployee: 'Добавить сотрудника',
    sources: {
      coexecutors: 'Соисполнители',
      assignee_and_coexecutors: 'Исполнитель и соисполнители',
      all_employees: 'Все сотрудники',
      role: 'Роль в задаче',
      employees: 'Сотрудники',
      field: 'Поле «Сотрудники»',
    },
    quorumLabel: 'Сколько нужно',
    quorum: {
      all: 'Все',
      any: 'Любой',
      count: 'Несколько',
    },
    quorumCountLabel: 'Сколько человек',
    orderLabel: 'Порядок',
    order: {
      parallel: 'Одновременно',
      sequential: 'По очереди',
    },
    waitingLabel: 'Пока ждём',
    pressedLabel: 'После нажатия',
    withdrawLabel: 'Кнопка отзыва',
    statusLabelsHint:
      'Как эти статусы называются в окне «Статусы участников» и в CSV. Пусто — стандартные названия.',
    windowHint: 'Что заполняет каждый — в окне кнопки: «Окно перехода» → «Редактировать окно».',
    excludeAuthorLabel: 'Не учитывать автора',
  },
};
