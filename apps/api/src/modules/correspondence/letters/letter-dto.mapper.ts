import { Inject, Injectable } from '@nestjs/common';
import {
  attachmentPreviewKind,
  isPdfDerivativeCandidate,
  ui,
  type CustomFieldRef,
  type CustomFieldValues,
  type LetterAccess,
  type LetterAttachment,
  type LetterCounterpartySuggestion,
  type LetterDetail,
  type LetterListItem,
  type LetterRef,
  type UserRef,
} from '@nodus/contracts';

import { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  FORMULA_CELLS,
  type FormulaCells,
  type FormulaHostState,
} from '../../custom-fields/ports/formula-cells.port.js';
import {
  DICTIONARY_READER,
  type DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import {
  COUNTERPARTY_READER,
  type CounterpartyReader,
} from '../../crm/ports/counterparty-reader.port.js';
import {
  PROJECT_READER,
  type ProjectActor,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { canManageRelations } from '../access/letter-access.js';
import { bodyOf, mailInfoOf, peopleOfRole } from './letter-detail.parts.js';
import { letterListAttributes } from './letter-list-attributes.js';
import type {
  LetterAttachedRefRow,
  LetterAttachmentRow,
  LetterDetailRow,
  LetterListRow,
} from './letter-row.js';
import { EMPTY_REFS, dateOnly, type LetterRefs } from './letter-refs.js';

/**
 * Сборка DTO писем (#55): ссылки — пачками через порты (типы и стадии —
 * «Процессы», корреспондент и подписант — CRM, сотрудники — directory,
 * способ поступления — справочник); подписанные ссылки файлов — только
 * после проверки видимости (её делает сервис до вызова маппера).
 */
@Injectable()
export class LetterDtoMapper {
  constructor(
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(COUNTERPARTY_READER) private readonly counterparties: CounterpartyReader,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(DICTIONARY_READER) private readonly dictionaries: DictionaryReader,
    @Inject(FILE_OBJECT_READER) private readonly files: FileObjectReader,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(FORMULA_CELLS) private readonly formulas: FormulaCells,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    private readonly signedUrls: SignedUrlService,
  ) {}

  /** Ссылки для страницы списка (стадии/типы/корреспонденты/сотрудники/справочник). */
  async refsOf(
    rows: readonly (LetterListRow | LetterDetailRow)[],
    extra: {
      contacts?: readonly string[];
      users?: readonly string[];
      /** Смотрящий: проект строки — только видимый ему (#52 Р13). */
      actor?: ProjectActor;
    } = {},
  ): Promise<LetterRefs> {
    const pick = <T>(values: (T | null)[]): string[] => [
      ...new Set(values.filter((value): value is T & string => Boolean(value))),
    ];
    const stageIds = pick(rows.map((row) => row.stageId));
    const typeIds = pick(rows.map((row) => row.typeId));
    const counterpartyIds = pick(rows.map((row) => row.counterpartyId));
    const receiptIds = pick(rows.map((row) => row.receiptMethodId));
    const sendMethodIds = pick(rows.map((row) => row.sendMethodId));
    const dictIds = [...new Set([...receiptIds, ...sendMethodIds])];
    const projectIds = pick(rows.map((row) => row.projectId));
    // Люди письма (#463, #464): адресат, исполнитель, расписавший; для исходящего — автор и подписавший.
    const userIds = pick([
      ...rows.map((row) => row.addresseeId),
      ...rows.map((row) => row.executorId),
      ...rows.map((row) => row.resolverId),
      ...rows.map((row) => (row.direction === 'outgoing' ? row.createdBy : null)),
      ...rows.map((row) => row.signedById),
      ...(extra.users ?? []),
    ]);
    const [stages, types, counterparties, dictItems, users, projects] = await Promise.all([
      this.catalog.stagesByIds(stageIds),
      this.catalog.typeRefs(typeIds),
      this.counterparties.refs(counterpartyIds),
      this.dictionaries.itemRefs(dictIds),
      this.profiles.findRefs(userIds),
      extra.actor ? this.projects.refsFor(extra.actor, projectIds) : Promise.resolve([]),
    ]);
    const contacts = extra.contacts?.length
      ? await this.counterparties.contactRefs(extra.contacts)
      : [];
    const refs = EMPTY_REFS();
    for (const stage of stages) refs.stages.set(stage.id, stage);
    for (const type of types) refs.types.set(type.id, type);
    for (const item of counterparties) refs.counterparties.set(item.id, item);
    for (const item of dictItems) {
      refs.receipts.set(item.id, { id: item.id, name: item.name });
      refs.deliveryMethods.set(item.id, { id: item.id, name: item.name });
    }
    for (const item of users) refs.users.set(item.id, item);
    for (const item of contacts) refs.contacts.set(item.id, item);
    for (const item of projects) refs.projects.set(item.id, item);
    return refs;
  }

  toListItem(
    row: LetterListRow | LetterDetailRow,
    refs: LetterRefs,
    attachmentCount: number,
    replyTo: LetterRef | null = null,
    viewed: boolean = false,
    attributes?: { refs: readonly CustomFieldRef[]; state?: FormulaHostState },
    extras?: {
      replies?: LetterRef[];
      requiresMyAction?: boolean;
      hasUnreadChat?: boolean;
    },
  ): LetterListItem {
    const stage = refs.stages.get(row.stageId);
    return {
      id: row.id,
      typeId: row.typeId,
      direction: row.direction as LetterListItem['direction'],
      stage: {
        id: row.stageId,
        name: stage?.name ?? 'Статус',
        order: stage?.sortOrder ?? 0,
        systemState: (stage?.systemState ??
          row.systemState) as LetterListItem['stage']['systemState'],
        color: (stage?.color ?? 'neutral') as LetterListItem['stage']['color'],
        outcome: (stage?.outcome ?? row.stageOutcome ?? null) as LetterListItem['stage']['outcome'],
      },
      regNumber: row.regNumber,
      regDate: dateOnly(row.regDate),
      registeredAt: row.registeredAt?.toISOString() ?? null,
      receivedAt: row.receivedAt.toISOString(),
      source: row.source as LetterListItem['source'],
      mailFromName: row.mailFromName,
      mailFromAddress: row.mailFromAddress,
      subject: row.subject,
      counterparty: row.counterpartyId
        ? (refs.counterparties.get(row.counterpartyId) ?? null)
        : null,
      theirNumber: row.theirNumber,
      theirDate: dateOnly(row.theirDate),
      receiptMethod: row.receiptMethodId ? (refs.receipts.get(row.receiptMethodId) ?? null) : null,
      // Проект письма — только видимый смотрящему; невидимый → null (#52 Р13).
      project: row.projectId ? (refs.projects.get(row.projectId) ?? null) : null,
      addressee: row.addresseeId ? (refs.users.get(row.addresseeId) ?? null) : null,
      // Резолюция (#463): исполнитель письма и расписавший — ссылки, как адресат.
      executor: row.executorId ? (refs.users.get(row.executorId) ?? null) : null,
      resolver: row.resolverId ? (refs.users.get(row.resolverId) ?? null) : null,
      // Исходящее (#464): автор, подпись, отправка, отметка «Ответ: Исх-…».
      author: row.createdBy ? (refs.users.get(row.createdBy) ?? null) : null,
      signedBy: row.signedById ? (refs.users.get(row.signedById) ?? null) : null,
      signedAt: row.signedAt?.toISOString() ?? null,
      signMethod: (row.signMethod ?? null) as LetterListItem['signMethod'],
      sentAt: row.sentAt?.toISOString() ?? null,
      sendMethod: row.sendMethodId ? (refs.deliveryMethods.get(row.sendMethodId) ?? null) : null,
      replies: extras?.replies ?? [],
      ...(extras?.requiresMyAction !== undefined
        ? { requiresMyAction: extras.requiresMyAction }
        : {}),
      ...(extras?.hasUnreadChat !== undefined ? { hasUnreadChat: extras.hasUnreadChat } : {}),
      assignmentsTotal: row.assignmentsTotal ?? 0,
      assignmentsClosed: row.assignmentsClosed ?? 0,
      spentMinutes: row.assignmentsSpentMinutes ?? 0,
      closedReason: row.closedReason ?? null,
      responseDeadline: dateOnly(row.responseDeadline),
      replyTo,
      attachmentCount,
      viewed,
      confidential: row.confidential,
      // Атрибуты строки (#632, Р9): значения (формулы типа наложены на
      // чтении), ссылки и формульное состояние — колонки без N+1.
      ...(attributes
        ? {
            customFields: {
              ...((row.customFields ?? {}) as CustomFieldValues),
              ...(attributes.state?.values ?? {}),
            } as LetterListItem['customFields'],
            customFieldRefs: attributes.refs as LetterListItem['customFieldRefs'],
            ...(attributes.state ? { customFieldFormulas: attributes.state.formulas } : {}),
          }
        : {}),
    };
  }

  async toListItems(
    rows: readonly LetterListRow[],
    counts: Map<string, number>,
    actor: ProjectActor,
    replyTos: ReadonlyMap<string, LetterRef> = new Map(),
    viewed: ReadonlySet<string> = new Set(),
    extras: {
      repliesByLetter?: ReadonlyMap<string, LetterRef[]>;
      requiresMyAction?: ReadonlySet<string>;
      unreadChat?: ReadonlySet<string>;
    } = {},
  ): Promise<LetterListItem[]> {
    const [refs, attributes] = await Promise.all([
      this.refsOf(rows, { actor }),
      letterListAttributes(this.customFields, this.formulas, rows, actor),
    ]);
    return rows.map((row) =>
      this.toListItem(
        row,
        refs,
        counts.get(row.id) ?? 0,
        replyTos.get(row.id) ?? null,
        viewed.has(row.id),
        attributes.get(row.id),
        {
          replies: extras.repliesByLetter?.get(row.id) ?? [],
          ...(extras.requiresMyAction
            ? { requiresMyAction: extras.requiresMyAction.has(row.id) }
            : {}),
          ...(extras.unreadChat ? { hasUnreadChat: extras.unreadChat.has(row.id) } : {}),
        },
      ),
    );
  }

  /** Деталь: тип, подписант, регистратор, файлы, тело и атрибуты.
   *  Почтовые подсказки (#56) вычисляет сервис чтения (динамика: контакт
   *  могут завести позже — Р6) и передаёт сюда готовыми. Участники и признак
   *  «проект заперт поручениями» (#463) считает сервис: маппер не ходит в
   *  порт задач. */
  async toDetail(
    row: LetterDetailRow,
    attachments: readonly LetterAttachmentRow[],
    access: LetterAccess,
    actor: ProjectActor,
    extra: {
      replyTo: LetterRef | null;
      replies?: LetterRef[];
      replySuggestion: LetterRef | null;
      counterpartySuggestion: LetterCounterpartySuggestion | null;
      attachedRefs: readonly LetterAttachedRefRow[];
      /** Строки `letter_participants` (#463): наблюдатели и получатели. */
      participants: readonly { userId: string; role: string }[];
      /** Держатели «требует моего действия» (#463, ADR-0026 п.2) — сотрудники
       *  из проекции `letter_action_holders`; имена гидрируются пачкой. */
      awaiting: readonly string[];
      /** Из письма уже созданы поручения — проект только для чтения. */
      projectLocked: boolean;
      /** Настроена ли отправка исходящей почты (#464). */
      mailSendConfigured?: boolean;
      /** Подписанты по умолчанию из глобального атрибута компании (#464). */
      defaultSigners?: UserRef[];
    },
  ): Promise<LetterDetail> {
    const refs = await this.refsOf([row], {
      contacts: row.signerId ? [row.signerId] : [],
      users: [
        ...(row.registrarId ? [row.registrarId] : []),
        ...extra.participants.map((participant) => participant.userId),
        ...extra.awaiting,
      ],
      actor,
    });
    const fileRefs = new Map(
      (await this.files.refs(attachments.map((a) => a.fileId))).map((f) => [f.id, f]),
    );
    const files: LetterAttachment[] = attachments.map((a) => {
      const file = fileRefs.get(a.fileId);
      const name = file?.name ?? 'Файл';
      const mime = file?.mime ?? 'application/octet-stream';
      const previewKind = attachmentPreviewKind(name, mime);
      return {
        id: a.id,
        fileId: a.fileId,
        role: a.role as LetterAttachment['role'],
        name,
        mime,
        size: file?.size ?? 0,
        contentId: a.contentId,
        inline: a.inline,
        url: this.signedUrls.fileContentUrl(a.fileId),
        pdfUrl:
          previewKind === 'office' && isPdfDerivativeCandidate(name)
            ? this.signedUrls.fileDerivativeUrl(a.fileId, 'pdf')
            : null,
        previewKind,
      };
    });
    const values = (row.customFields ?? {}) as LetterDetail['customFields'];
    // «Приложенные письма» (#461, Р3): организация — всегда контрагент
    // справочника (вердикт 05.11.2026); ссылки гидрируются пачкой.
    const attachedCounterpartyIds = [
      ...new Set(extra.attachedRefs.map((ref) => ref.counterpartyId)),
    ];
    const attachedCounterparties = new Map(
      (await this.counterparties.refs(attachedCounterpartyIds)).map((ref) => [ref.id, ref]),
    );
    return {
      ...this.toListItem(
        row,
        refs,
        // Скрепка в списке — только настоящие вложения: тело письма и главный
        // документ (скан) — части самого письма, а не приложения (вердикт 28.10).
        files.filter((file) => file.role === 'attachment' && !file.inline).length,
        extra.replyTo,
        // Карточку показывают только тому, кто её открыл — он и просмотрел.
        true,
        undefined,
        { replies: extra.replies ?? [] },
      ),
      type: refs.types.get(row.typeId) ?? {
        id: row.typeId,
        code: 'letter',
        name: 'Письмо',
        category: 'letter',
        icon: 'send',
        color: 'info',
      },
      signer: row.signerId ? (refs.contacts.get(row.signerId) ?? null) : null,
      registrar: row.registrarId ? (refs.users.get(row.registrarId) ?? null) : null,
      mail: mailInfoOf(row),
      replySuggestion: extra.replyTo ? null : extra.replySuggestion,
      counterpartySuggestion: extra.counterpartySuggestion,
      attachments: files,
      body: bodyOf(files),
      customFields: values,
      customFieldRefs: await this.customFields.refs(values, actor),
      attachedRefs: extra.attachedRefs.map((ref) => ({
        id: ref.id,
        number: ref.number,
        // Контрагент удалён/архивирован после записи строки — имя-заглушка,
        // строка не исчезает из реестра письма.
        counterparty: attachedCounterparties.get(ref.counterpartyId) ?? {
          id: ref.counterpartyId,
          name: ui.counterparties.archivedBadge,
        },
        date: dateOnly(ref.letterDate),
      })),
      canManageRelations: canManageRelations(actor, row),
      access,
      // Резолюция (#463): текст — реквизит карточки; наблюдатели и получатели
      // ознакомления — строки участников своих ролей.
      resolution: row.resolution,
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      observers: peopleOfRole(refs.users, extra.participants, 'observer'),
      readers: peopleOfRole(refs.users, extra.participants, 'reader'),
      // «От кого ждут кнопку» (#463, ADR-0026 п.2): держатели проекции —
      // ссылки сотрудников, как адресат. Раунд сбора (`press`) подмешивает
      // сервис чтения (`LettersQueryService.detail`): маппер в порты движка
      // не ходит.
      awaiting: extra.awaiting
        .map((userId) => refs.users.get(userId))
        .filter((user): user is UserRef => user !== undefined),
      press: null,
      projectLocked: extra.projectLocked,
      // Исходящее (#464): адресаты, примечание и ошибка отправки, флаг SMTP и подписанты компании.
      sentToEmails: (row.sentToEmails as LetterDetail['sentToEmails']) ?? null,
      sendNote: row.sendNote ?? null,
      sendError: row.sendError ?? null,
      mailSendConfigured: extra.mailSendConfigured ?? false,
      defaultSigners: extra.defaultSigners ?? [],
    };
  }
}
