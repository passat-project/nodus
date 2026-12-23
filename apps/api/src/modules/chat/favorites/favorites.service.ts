import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  CHAT_EVENTS,
  ErrorCode,
  type AddFavoritesBody,
  type FavoriteCard,
  type FavoriteLabelList,
  type FavoriteSource,
  type FavoriteSources,
  type ListFavoritesQuery,
  type Paginated,
  type UpdateFavoriteBody,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import { runPaginatedWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { ConversationsWriteRepository } from '../conversations/conversations-write.repository.js';
import { MessagesRepository } from '../messages/messages.repository.js';
import { MessagesWriteRepository } from '../messages/messages-write.repository.js';
import { FavoriteCardMapper } from './favorite-card.mapper.js';
import { FavoritesRepository } from './favorites.repository.js';
import { FavoriteSourcesRepository } from './favorite-sources.repository.js';

const favoriteCursorSchema = z.object({ t: z.iso.datetime(), id: z.uuid() });

/**
 * Избранное (#171): личные закладки-ссылки на сообщения. Звезда мгновенна
 * (идемпотентна PK user×message), события — в outbox той же транзакции,
 * только в user-комнату владельца (личное состояние, как прочитанность).
 * Приватность: звезда ставится только на сообщения бесед, где владелец
 * участник; карточки исключённых бесед перестают выдаваться (репозиторий).
 */
@Injectable()
export class FavoritesService {
  constructor(
    private readonly favorites: FavoritesRepository,
    private readonly cards: FavoriteCardMapper,
    private readonly messages: MessagesRepository,
    private readonly writes: MessagesWriteRepository,
    private readonly conversations: ConversationsRepository,
    private readonly conversationWrites: ConversationsWriteRepository,
    private readonly eventBus: EventBus,
    private readonly txRunner: TransactionRunner,
    private readonly sourcesRepo: FavoriteSourcesRepository,
  ) {}

  /** Список карточек: ключ по моменту закладки (свежие первыми, с fallback раскладки по `q`, #1807). */
  async list(userId: string, query: ListFavoritesQuery): Promise<Paginated<FavoriteCard>> {
    const cursor = query.cursor ? decodeCursor(query.cursor, favoriteCursorSchema) : null;
    const buildQuery = (effectiveQ: string): ListFavoritesQuery =>
      query.q !== undefined && effectiveQ !== query.q ? { ...query, q: effectiveQ } : query;
    const { result } = await runPaginatedWithLayoutFallback(
      query.q,
      Boolean(query.cursor),
      (effectiveQ) => this.favorites.list(userId, buildQuery(effectiveQ), cursor),
      (res) => res.rows.length === 0,
      (originalQ) =>
        this.favorites
          .list(userId, { ...query, q: originalQ, limit: 1 }, null)
          .then((res) => res.rows.length > 0),
    );
    return {
      items: await this.cards.toDtos(result.rows, userId),
      nextCursor: result.nextCursor
        ? encodeCursor({ t: result.nextCursor.t, id: result.nextCursor.id })
        : null,
    };
  }

  /** Подсказки существующих эмодзи-меток (чипы поиска витрины). */
  async labels(userId: string): Promise<FavoriteLabelList> {
    return { items: await this.favorites.distinctLabels(userId) };
  }

  /**
   * Источники «Избранного» (#211 Ф3, реф Telegram Saved): чаты, откуда
   * прилетали звёзды (новые закладки сверху), счётчики категорий ПО КАРТОЧКАМ
   * звёзд (ревизия 05.10 — НЕ stats беседы «Избранное»: избранное живёт в
   * чужих беседах) и псевдоисточник «Записи». Читает только закладки самого
   * владельца (личное состояние, как список).
   */
  async sources(userId: string): Promise<FavoriteSources> {
    const [rows, summary] = await Promise.all([
      this.sourcesRepo.sourceRows(userId),
      this.sourcesRepo.sourcesSummary(userId),
    ]);
    // У direct-бесед `conversations.title` в БД всегда NULL — резолвим имя
    // собеседника по контракту `favoriteSourceSchema` (#1678), чтобы панель
    // источников не показывала сырой UUID даже для бесед вне первой страницы.
    const unresolvedDirectIds = rows
      .filter((row) => row.type === 'direct' && row.title === null)
      .map((row) => row.id);
    const directNames =
      unresolvedDirectIds.length > 0
        ? await this.cards.resolveDirectNames(unresolvedDirectIds, userId)
        : new Map<string, string>();
    return {
      notes: { count: summary.notesCount, lastAt: summary.notesLast?.toISOString() ?? null },
      sources: rows.map((row) => ({
        conversationId: row.id,
        title: row.title ?? directNames.get(row.id) ?? null,
        conversationType: row.type as FavoriteSource['conversationType'],
        lastFavoritedAt: row.last.toISOString(),
        count: row.count,
      })),
      counts: summary.counts,
    };
  }

  /**
   * Поставить звёзды (одна или цепочка мультиселекта): порядок массива =
   * порядок потока «Избранного» (createdAt = now+i мс, канон forward). Чужие
   * беседы/удалённые сообщения молча пропускаются (не раскрываем
   * существование); уже стоящие — идемпотентно в ответе без дублей событий.
   * Записи собственного «Избранного» (direct с собой) РАЗРЕШЕНЫ с ревизии
   * 04.10 раунд 5: звезда на запись = строка личных тэгов-реакций (витрина
   * дедуплицирует запись/карточку одного сообщения; UI-звезда внутри
   * витрины по-прежнему скрыта — self-reference тумблера).
   */
  async add(userId: string, body: AddFavoritesBody): Promise<{ items: FavoriteCard[] }> {
    const uniqueIds = [...new Set(body.messageIds)];
    const rows = await this.messages.findByIds(uniqueIds);
    const byId = new Map(rows.map((row) => [row.id, row]));

    // Право: только сообщения бесед, где владелец — участник (I8: нечлен
    // не может сохранить ссылку на чужой контент).
    const allowed: { messageId: string; conversationId: string }[] = [];
    for (const messageId of uniqueIds) {
      const row = byId.get(messageId);
      if (!row) continue;
      // Надгробие/бесследно удалённое и системные логи (#733) — не звездим:
      // карточка-призрак удалённого и системные строки не попадают в витрину.
      if (row.deletedAt !== null || row.obliterated || row.kind === 'system') continue;
      if (!(await this.conversations.findMembership(row.conversationId, userId))) continue;
      allowed.push({ messageId, conversationId: row.conversationId });
    }

    await this.txRunner.run(async (tx) => {
      const existing = await this.favorites.findExisting(
        userId,
        allowed.map((a) => a.messageId),
        tx,
      );
      const now = Date.now();
      const created: string[] = [];
      for (const [index, item] of allowed.entries()) {
        if (existing.has(item.messageId)) continue;
        const inserted = await this.favorites.create(
          userId,
          item.messageId,
          new Date(now + index),
          tx,
        );
        if (inserted) {
          created.push(item.messageId);
          await this.eventBus.emit(
            tx,
            CHAT_EVENTS.FAVORITE_ADDED,
            { userId, conversationId: item.conversationId, messageId: item.messageId },
            { actorId: userId, aggregateType: 'message', aggregateId: item.messageId },
          );
        }
      }
      // Активность «Избранного» (фидбек приёмки #215): новая звезда — как
      // новое сообщение — поднимает беседу «Избранное» в списке (сортировка
      // по last_message_at), иначе добавленное никто не заметит. Клиент
      // рефечит список по событию favorite_added. Find-or-create: у самой
      // первой звезды чат появляется в списке сразу.
      if (created.length > 0) {
        const notes = await this.conversationWrites.findOrCreateDirect(userId, userId, tx);
        if (notes) await this.writes.touchLastMessageAt(notes.id, tx);
      }
      return created;
    });

    // Ответ — карточки всех доступных запрошенных (вставленные + стоявшие):
    // «звезда мгновенна», повтор запроса тем же Idempotency-Key — тот же состав.
    const cardRows = await Promise.all(
      allowed.map(({ messageId }) => this.favorites.findRow(userId, messageId)),
    );
    const cards = await this.cards.toDtos(
      cardRows.filter((row): row is NonNullable<typeof row> => row !== null),
      userId,
    );
    // Порядок ответа — порядок запроса (карточки цепочки в порядке выделения).
    const order = new Map(allowed.map((a, i) => [a.messageId, i]));
    cards.sort((a, b) => (order.get(a.messageId) ?? 0) - (order.get(b.messageId) ?? 0));
    return { items: cards };
  }

  /** Снять звезду: 204 всегда (незвёздное — тихо, toggle-идемпотентность). */
  async remove(userId: string, messageId: string): Promise<void> {
    const row = await this.favorites.findRow(userId, messageId);
    if (!row) return;
    await this.txRunner.run(async (tx) => {
      const removed = await this.favorites.delete(userId, messageId, tx);
      if (removed) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.FAVORITE_REMOVED,
          { userId, conversationId: row.conversation.id, messageId },
          { actorId: userId, aggregateType: 'message', aggregateId: messageId },
        );
      }
    });
  }

  /** Личные эмодзи-метки закладки (мультивыбор, весь состав массивом).
   *  Приватность: карточка с контентом оригинала выдаётся только действующим
   *  участникам беседы-источника — исключённый теряет и её (NOT_FOUND). */
  async update(userId: string, messageId: string, body: UpdateFavoriteBody): Promise<FavoriteCard> {
    const existing = await this.favorites.findRow(userId, messageId);
    if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Favorite not found');
    if (!(await this.conversations.findMembership(existing.conversation.id, userId))) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Favorite not found');
    }
    const row = await this.txRunner.run(async (tx) => {
      const updated = await this.favorites.update(userId, messageId, { labels: body.labels }, tx);
      if (!updated) return null;
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.FAVORITE_UPDATED,
        { userId, conversationId: updated.conversation.id, messageId },
        { actorId: userId, aggregateType: 'message', aggregateId: messageId },
      );
      return updated;
    });
    if (!row) throw new DomainException(ErrorCode.NOT_FOUND, 'Favorite not found');
    const [card] = await this.cards.toDtos([row], userId);
    return card!;
  }
}
