import type { InjectionToken } from '@nestjs/common';
import type { UserRef } from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';

/**
 * Порт чтения профиля сотрудника (ADR-0012): модулям нужны ФИО/аватар для
 * DTO (авторы сообщений, исполнители задач), но таблица users принадлежит
 * directory — прямой доступ из чужих репозиториев запрещён (I3/I6).
 * Первый потребитель — chat (#58). users — core-shared таблица (прецедент
 * auth.repository), реализация — core/ports/user-profile.provider.ts, биндинг
 * токена — в модуле-потребителе (детали — ADR-0012).
 * Появление порта = появление первого потребителя (ADR-0010: пустых портов нет).
 */
export interface UserProfileReader {
  /** Профили по id (без сортировочных гарантий); отсутствующие — пропущены.
   *  tx: чтение ВНУТРИ транзакции отправителя — по её соединению (иначе
   *  параллельные отправки берут второе соединение пула и голодают его,
   *  раунд 3: payload message_sent собирается в транзакции).
   *  options.avatarTtlSeconds — явный потолок TTL подписи аватара (#1325, Web Push:
   *  WEB_PUSH_TTL_SECONDS = 24 ч, независимо от большего STORAGE_URL_TTL_SECONDS). */
  findRefs(
    userIds: string[],
    tx?: TransactionClient,
    options?: { avatarTtlSeconds?: number },
  ): Promise<UserRef[]>;

  /** Профили для выгрузки (#1121): ФИО + подразделение + должность.
   *  Отдельный метод, чтобы DTO ленты не тянул лишние поля; отсутствующие
   *  id пропускаются. */
  findExportProfiles(userIds: string[], tx?: TransactionClient): Promise<UserExportProfile[]>;

  /** Подстрочный поиск по отображаемому имени (только `active`, ILIKE, без курсора — объём ≤ штата). */
  searchByDisplayName(query: string, limit: number): Promise<UserRef[]>;

  /** Подстрочный поиск по отображаемому имени среди ВСЕХ статусов (вкл. уволенных, #1686):
   *  нужен для поиска существующих `direct`-чатов и поиска в секции «Уволенные» беседы. */
  searchAllByDisplayName?(query: string, limit: number): Promise<UserRef[]>;

  /** Лёгкий поиск только `id` сотрудников всех статусов по ФИО без подписи URL аватаров (#2021):
   *  используется для сопоставления `actor_id` в поиске уведомлений без лишней нагрузки HMAC. */
  searchAllIdsByDisplayName?(query: string, limit: number): Promise<string[]>;

  /** Активные сотрудники из списка id (#176, chat): @упоминание уведомляет
   *  только действующих — деактивированный остаётся чипом-ссылкой в истории.
   *  tx: чтение по соединению транзакции отправителя. */
  filterActiveUserIds(userIds: string[], tx?: TransactionClient): Promise<string[]>;

  /** Уволенные (`deactivated`) сотрудники из списка id (#1686): для скрытой секции
   *  участников чата и разделения счётчиков без загрузки полных профилей. */
  findDeactivatedUserIds?(userIds: string[], tx?: TransactionClient): Promise<string[]>;

  /** Все уволенные (`deactivated`) сотрудники (#1686): фильтр скрытия старых
   *  личных чатов (`direct`) и уволенных участников в `chat` без `JOIN users` (I3/I6). */
  listDeactivatedIds?(tx?: TransactionClient): Promise<string[]>;

  /** Все активные сотрудники (#434, источник «Все сотрудники»): снимок
   *  состава на старте сбора; порядок — по ФИО для стабильных отметок. */
  listActiveIds(tx?: TransactionClient): Promise<string[]>;

  /** Первый действующий администратор портала (`roles.code = 'admin'`) для системного владения (#1590). */
  findFirstActiveAdminId?(tx?: TransactionClient): Promise<string | null>;

  /** Дни рождения действующих сотрудников в окне [fromDate, toDate] без года рождения. */
  findBirthdaysInRange(
    fromDate: string,
    toDate: string,
  ): Promise<{ user: UserRef; date: string }[]>;

  /** Ставки сотрудников (`workRate`, по умолчанию 1.0) для расчёта переработок
   *  на Главной (#1201, ADR-0012): без прямого SELECT users из чужих модулей. */
  findWorkRates?(userIds: string[]): Promise<Map<string, number>>;

  /** Идентификаторы активных сотрудников подразделения (`null` = без подразделения, #1201, #38)
   *  в алфавитном порядке ФИО. */
  findIdsByDepartment?(departmentId: string | null, tx?: TransactionClient): Promise<string[]>;

  /** Батчевый поиск активных сотрудников набора управленческих подразделений и их поддеревьев (#1466). */
  findIdsByDepartments?(
    departmentIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<string[]>;

  /** Email сотрудника по id для проверки `ADMIN_SUPERVISION_EMAILS` в фоновых воркерах (#2018). */
  findEmailById?(userId: string, tx?: TransactionClient): Promise<string | null>;

  /** Проверяет, есть ли у сотрудника живая сессия с активным «Режимом администратора» (#2018). */
  hasActiveAdminMode?(userId: string, tx?: TransactionClient): Promise<boolean>;
}

/** Профиль для Excel-выгрузки опроса (#1121). */
export interface UserExportProfile {
  id: string;
  displayName: string;
  departmentName: string | null;
  positionName: string | null;
}

export const USER_PROFILE_READER: InjectionToken = 'USER_PROFILE_READER';
