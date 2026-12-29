import type { LetterRef } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Порт письма для моста чата (#55, Р10, ADR-0012): модуль chat не читает
 * `letters` и не знает правил видимости — он спрашивает владельца данных.
 * Порт экспортирует `CorrespondencePortsModule`; реализация — провайдер
 * модуля correspondence.
 */
export const LETTER_CHAT_READER = Symbol('LETTER_CHAT_READER');

/** Состав беседы письма: адресат — владелец, участники — члены. */
export interface LetterChatRoster {
  ownerId: string;
  /** Признак активности владельца (`false`, если `ownerId` деактивирован и не должен возвращаться в чат, #1711). */
  ownerActive?: boolean;
  members: { userId: string; muted: boolean }[];
}

/** Сотрудник для проверки видимости (id + права из токена). */
export interface LetterViewer {
  id: string;
  permissions: readonly string[];
}

/** Метаданные письма для карточки общей «Ленты» проекта (#456). */
export interface LetterFeedMeta {
  id: string;
  regNumber: string | null;
  subject: string | null;
  statusName: string | null;
  closed: boolean;
  confidential: boolean;
  registered: boolean;
}

/** Состояние приватности письма для классификации вложений чата в «Хранилище» (#1709). */
export interface LetterStoragePrivacyState {
  confidential: boolean;
  registeredAt: Date | null;
  deletedAt: Date | null;
  projectId: string | null;
}

export interface LetterChatReader {
  /** Состав по письму; null — письма нет либо беседы ещё не существует:
   *  незарегистрированное без участников (обсуждение не начали — Р10,
   *  редизайн #56) и зарегистрированное без адресата. */
  roster(letterId: string): Promise<LetterChatRoster | null>;

  /** Ссылки на письма пачкой (превью ссылок, список бесед). */
  refs(ids: readonly string[]): Promise<LetterRef[]>;

  /** id живых писем, чей номер/тема содержат запрос (#956): серверный
   *  поиск бесед писем по названию сущности (чат фильтрует СВОИ letter_id). */
  searchIds(query: string, limit: number): Promise<string[]>;

  /** Видимость письма той же функцией, что у карточки (Р7): невидимое —
   *  false без оракула (чат отвечает 404). */
  canView(letterId: string, viewer: LetterViewer): Promise<boolean>;

  /** projectId живого письма (#634): шаг «Написать в чат» в канал проекта
   *  записи. null — письма нет (удалено) или оно вне проекта. */
  projectIdOf(letterId: string): Promise<string | null>;

  /** projectId живого НЕконфиденциального письма: защита общего канала
   *  проекта от утечки полей конфиденциальных писем (SEC-11). */
  publicProjectIdOf?(letterId: string): Promise<string | null>;

  /** Вправе ли сотрудник добавлять наблюдателей в письмо (плашка приглашения
   *  после @упоминания не-участника в чате письма, #440). */
  canInviteObservers(letterId: string, viewer: LetterViewer): Promise<boolean>;

  /**
   * Возвращает множество `letterId` из переданного списка, для которых хранение
   * и индексация текста вложений запрещены (ADR-0050, #1250): конфиденциальные,
   * мягко удалённые или отсутствующие письма.
   */
  textDeniedLetterIds(ids: readonly string[], tx?: TransactionClient): Promise<Set<string>>;

  /**
   * Батчево возвращает состояние приватности писем для классификации вложений чата
   * в «Хранилище» (#1709): конфиденциальность, регистрация, мягкое удаление и проект.
   */
  letterPrivacyStates?(
    ids: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, LetterStoragePrivacyState>>;

  /**
   * Возвращает множество удалённых или отсутствующих `letterId` из переданного списка (#1264):
   * позволяет поисковому провайдеру чата отличать удалённое письмо (tombstone) от
   * живого конфиденциального (строка в индексе без OCR-выдержек и векторов).
   */
  deletedLetterIds?(ids: readonly string[]): Promise<Set<string>>;

  /** `projectId` и признак завершения/удаления письма для синхронизации `conversations` и проверки пересылки (#456, #2006). */
  projectIdAndClosed?(
    letterId: string,
    tx?: TransactionClient,
  ): Promise<{ projectId: string | null; closed: boolean; deleted: boolean } | null>;

  /** Батч-чтение приватности и проекта писем под `ORDER BY id ASC FOR SHARE` внутри `tx` (защита от TOCTOU при пересылке, #2006). */
  forwardPrivacyStates?(
    letterIds: readonly string[],
    tx: TransactionClient,
  ): Promise<Map<string, { projectId: string | null; confidential: boolean; deleted: boolean }>>;

  /** Видимые актору живые письма в проекте (для общей «Ленты» и витрины проекта, I8, #456, #1510).
   *  Опциональный `onlyIds` сужает выборку до конкретных кандидатов. */
  visibleLetterIdsInProject?(
    viewer: LetterViewer,
    projectId: string,
    onlyIds?: readonly string[],
  ): Promise<string[]>;

  /** Батч метаданных писем для карточек «Ленты» проекта (#456). */
  letterFeedMeta?(letterIds: readonly string[]): Promise<LetterFeedMeta[]>;

  /**
   * Возвращает `true`, только если письмо живо, не конфиденциально и уже
   * зарегистрировано: незарегистрированные письма не рассылают `chat.project_activity`
   * и не открываются не-участникам в «Ленте»/«Витрине» проекта (#456, #1711).
   */
  isPublicToProject?(letterId: string): Promise<boolean>;

  /**
   * Батчево возвращает id писем из пачки, недоступных не-участникам проекта
   * (конфиденциальные, незарегистрированные, удалённые/отсутствующие или из секретных проектов, #1711).
   */
  nonPublicLetterIds?(ids: readonly string[]): Promise<Set<string>>;

  /** Добавляет участника проекта в обсуждение неконфиденциального зарегистрированного письма (#456). */
  joinAsObserver?(
    letterId: string,
    viewer: LetterViewer,
    expectedProjectId?: string,
  ): Promise<'joined' | 'already_member' | 'forbidden'>;
}
