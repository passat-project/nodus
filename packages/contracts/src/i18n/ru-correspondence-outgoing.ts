/**
 * Русские строки UI для исходящих писем (#464), формы создания письма
 * и журналов/счётчиков корреспонденции (#465). Вынесены из `ru-correspondence.ts`
 * для соблюдения инварианта I5 (≤ 300 строк в файле).
 */
export const ruCorrespondenceOutgoing = {
  /** Исходящие письма (#464): создание, ответ, подпись, отправка, файлы. */
  outgoing: {
    createButton: 'Создать исходящее',
    createTitle: 'Новое исходящее письмо',
    replyButton: 'Ответить',
    replyTitle: 'Ответное исходящее письмо',
    replySubjectPrefix: (
      theirNumber: string | null,
      theirDate: string | null,
      subject: string | null,
    ): string => {
      const parts: string[] = [];
      if (theirNumber) parts.push(`На № ${theirNumber}`);
      if (theirDate) parts.push(`от ${theirDate}`);
      const head = parts.join(' ');
      if (head && subject) return `${head}. ${subject}`;
      return head || subject || 'Ответное письмо';
    },
    subjectLabel: 'Тема письма',
    subjectPlaceholder: 'Краткое содержание исходящего письма',
    typeLabel: 'Тип письма',
    recipientContact: 'Адресат у корреспондента',
    recipientContactPlaceholder: 'Выберите контактное лицо',
    replyToLabel: 'В ответ на',
    mainDocumentLabel: 'Основной документ (Word или PDF)',
    attachmentsLabel: 'Приложения',
    uploadDocument: 'Загрузить документ',
    replaceDocument: 'Заменить документ',
    addAttachment: 'Добавить приложение',
    removeAttachment: 'Удалить файл',
    editInOffice: 'Редактировать в редакторе',
    frozenHint: 'Документ и приложения заморожены на время маршрута',
    uploadSignedScan: 'Приложить скан подписанного',
    replaceSignedScan: 'Заменить скан',
    signedScanRole: 'Скан подписанного письма',
    signedScanRequired: 'Для отправки по почте приложите скан подписанного письма',
    authorLabel: 'Автор',
    signedByLabel: 'Подписал',
    signedOnPaper: 'На бумаге',
    signedByEsign: 'Электронная подпись',
    esignUnavailable: 'Электронная подпись появится после подключения ключа в приложении Nodus',
    signMethodLabel: 'Способ подписи',
    signPersonLabel: 'Кто подписал',
    signPersonPlaceholder: 'Выберите подписанта',
    sentAtLabel: 'Дата отправки',
    sendMethodLabel: 'Способ отправки',
    sendMethodPlaceholder: 'Выберите способ отправки',
    sendNoteLabel: 'Примечание',
    sendNotePlaceholder: 'Номер трека, ФИО курьера или комментарий',
    sendErrorTitle: 'Не удалось отправить письмо по почте',
    sendMailTitle: 'Отправить по почте',
    sendMailTo: 'Кому',
    sendMailCc: 'Копия',
    sendMailAddEmail: 'Добавить адрес…',
    sendMailSubject: 'Тема письма',
    sendMailBody: 'Сопроводительный текст',
    sendMailAttachments: 'Вложения',
    sendMailLargeWarning: 'Файл больше 50 МБ — отправка по почте не пройдёт',
    sendMailNotConfigured: 'Отправка по почте не настроена на сервере',
    sendMailDefaultBody: (regNumber: string | null, regDate: string | null): string =>
      regNumber
        ? `Направляем исходящее письмо № ${regNumber}${regDate ? ` от ${regDate}` : ''}.`
        : 'Направляем исходящее письмо.',
    sendMailSubmit: 'Отправить',
    sendingBadge: 'Отправляется…',
    replyBadgePrefix: 'Ответ:',
    createdToast: 'Черновик исходящего создан',
    sentQueuedToast: 'Письмо поставлено в очередь отправки',
    sentOtherToast: 'Отправка зафиксирована',
    scanUploadedToast: 'Скан подписанного письма приложен',
    replyPickerTitle: 'Выбрать входящее письмо',
    replyPickerPlaceholder: 'Выбрать входящее письмо…',
    replyPickerSearch: 'Поиск по №, их №, теме или корреспонденту…',
    replyPickerFilters: 'Фильтры',
    replyPickerResetFilters: 'Сбросить',
    replyPickerOnlyUnanswered: 'Только без ответа',
    replyPickerRegDate: 'Дата регистрации',
    replyPickerDateFrom: 'От',
    replyPickerDateTo: 'До',
    replyPickerLoadMore: 'Показать ещё',
  },
  /** Форма создания письма в общем редакторе окон (#464, решение 09.11). */
  createForm: {
    titleLabel: 'Тема письма',
    typeLabel: 'Тип письма',
    fields: {
      counterparty: 'Корреспондент',
      signer: 'Адресат у корреспондента',
      project: 'Проект',
      replyTo: 'В ответ на',
      mainDocument: 'Основной документ',
      attachments: 'Приложения',
      confidential: 'Конфиденциально',
    },
  },
  /** Журналы, пресеты и счётчики (#465). */
  journals: {
    requiresMyAction: 'Требует моего действия',
    unreadChat: 'Новое в чате',
    presetActionRequired: 'Требует моего действия',
    presetUnanswered: 'Не отвечено',
    presetAwaitingMyClose: 'Ждёт моего закрытия',
    presetMyOutgoing: 'Я — автор',
    presetConfidential: 'Конфиденциальные (мои)',
    filterActiveNew: 'Новые',
    filterClosedUnregistered: 'Закрытые без регистрации',
    closedReasonColumn: 'Причина закрытия',
    assignmentsColumn: 'Поручения',
    spentHoursColumn: 'Часы',
    repliesColumn: 'Ответ',
    authorColumn: 'Автор',
    signedByColumn: 'Подписал',
    sentAtColumn: 'Отправлено',
    sendMethodColumn: 'Способ отправки',
    executorColumn: 'Исполнитель письма',
    resolverColumn: 'Расписавший',
  },
} as const;
