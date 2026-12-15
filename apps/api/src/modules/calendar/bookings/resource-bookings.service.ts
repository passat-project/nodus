import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  ErrorCode,
  RESOURCE_EVENTS,
  type AuthUser,
  type CreateResourceBookingBody,
  type CreateResourceBookingResponse,
  type ListResourceBookingsQuery,
  type ResourceBooking,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  SAVED_VIEW_READER,
  type SavedViewReader,
} from '../../views/ports/saved-view-reader.port.js';
import { CalendarAccessService, parseResourceTypeForm } from '../calendar-access.service.js';
import {
  BOOKING_FILTER_EVAL_SPEC,
  bookingFilterTarget,
  resolveCalendarFilterContext,
} from '../calendar-filter.helper.js';
import { syncReturnRemindersFromCreateRowsTx } from '../meetings/meeting-resources-detach.helper.js';
import { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import { BookingAvailabilityService } from './booking-availability.service.js';
import {
  BookingSlotConflictSignal,
  assertBookingListWindow,
  assertRequiredFormSlots,
  bookingConflictException,
  isExclusionViolation,
} from './booking-conflict.helpers.js';
import {
  assertCreateBookingAccess,
  resolveInitialBookingStatus,
  resolvePendingApprovalManagers,
} from './booking-events.helper.js';
import { BookingPresenterService } from './booking-presenter.service.js';
import {
  buildBookingCreatedPayload,
  expandBookingOccurrences,
  groupBusyByResource,
  persistBookingBatch,
  pickFreeResourcePair,
  recordBusySlot,
  usedSlotsForInterval,
  type PlannedBookingOccurrence,
} from './booking-slot-picker.helper.js';
import { ResourceBookingsRepository } from './resource-bookings.repository.js';

/**
 * Основной сервис бронирований ресурсов (#470, Р3/Р4/Р7):
 * - `list` / `getById`;
 * - `create` (одиночные, парные «Авто + Водитель», «Любой свободный», серии `expandRecurrence`,
 *   `ORDER BY id ASC FOR UPDATE`, батчевый подбор слотов + `createMany` без N+1, перехват `23P01`).
 */
@Injectable()
export class ResourceBookingsService {
  constructor(
    private readonly bookingsRepo: ResourceBookingsRepository,
    private readonly resourcesRepo: ResourcesRepository,
    private readonly availability: BookingAvailabilityService,
    private readonly access: CalendarAccessService,
    private readonly presenter: BookingPresenterService,
    private readonly txRunner: TransactionRunner,
    private readonly events: EventBus,
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly cfRegistry: CustomFieldRegistry,
    @Optional() private readonly reminders?: CalendarRemindersService,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
  ) {}

  /** Список бронирований в окне `[from, to]` (ограничение ширины окна `maxWindowDays`). */
  async list(
    user: AuthUser,
    query: ListResourceBookingsQuery,
  ): Promise<{ items: ResourceBooking[] }> {
    const { from, to } = assertBookingListWindow(query.from, query.to);
    const filterCtx = await resolveCalendarFilterContext({
      entity: 'resource_booking',
      viewId: query.viewId,
      filterTree: query.filterTree,
      user,
      savedViews: this.savedViews,
      actorResolver: this.actorResolver,
    });
    const rows = await this.bookingsRepo.findInWindow({
      from,
      to,
      typeId: query.typeId,
      resourceId: query.resourceId,
      holderUserId: query.holderUserId,
      ownerUserId: query.ownerUserId,
      includeCancelled: query.includeCancelled ?? false,
    });
    const items = await this.presenter.presentMany(rows, user);
    // Пост-масочная фильтрация (I-F4): строго после маскировки detailsHidden в presenter.presentMany.
    if (!filterCtx) return { items };
    return {
      items: items.filter((dto, index) =>
        filterCtx.matches(bookingFilterTarget(dto, rows[index]), BOOKING_FILTER_EVAL_SPEC),
      ),
    };
  }

  /** Карточка одной брони по ID (`GET /resources/bookings/:id`). */
  async getById(user: AuthUser, id: string): Promise<ResourceBooking> {
    const row = await this.bookingsRepo.findById(id);
    if (!row) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
    return this.presenter.presentOne(row, user);
  }

  /** Создание одиночного, парного или повторяющегося бронирования (`POST /resources/bookings`). */
  async create(
    user: AuthUser,
    body: CreateResourceBookingBody,
  ): Promise<CreateResourceBookingResponse> {
    const actor = await this.access.resolveActor(user);
    const withLinked = Boolean(body.withLinked);
    const conflictPolicy = body.conflictPolicy ?? 'fail';
    const occurrences = expandBookingOccurrences(body);
    if (occurrences.length === 0) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Правило повторения не даёт ни одного вхождения в заданном периоде',
      );
    }

    const conflictRef: {
      current: {
        startsAt: Date;
        endsAt: Date | null;
        primaryIds: string[];
        linkedIds: string[];
      } | null;
    } = { current: null };

    try {
      const result = await this.txRunner.runRetryable(async (tx) => {
        const { type, linkedType, primaryIds, linkedIds } =
          await this.availability.resolveCandidates(
            body.selection,
            withLinked,
            body.linkedResourceId,
            tx,
          );
        const viewer = this.access.viewerFor(type.accessJson, actor);
        const needLinked = Boolean(withLinked && type.linkedResourceTypeId);
        const linkedViewer = linkedType
          ? this.access.viewerFor(linkedType.accessJson, actor)
          : null;
        const holderUserId = body.holderUserId ?? user.id;
        assertCreateBookingAccess({
          userId: user.id,
          holderUserId,
          endsAt: body.endsAt,
          needLinked,
          actor,
          viewer,
          linkedViewer,
          allowOpenEnded: type.allowOpenEnded,
        });

        const lockIds = [...new Set([...primaryIds, ...linkedIds])];
        if (primaryIds.length === 0 || (needLinked && linkedIds.length === 0)) {
          throw new DomainException(
            ErrorCode.RESOURCE_UNAVAILABLE,
            'Нет доступных ресурсов выбранного типа',
          );
        }

        const lockedRows = await this.resourcesRepo.lockByIdsForUpdate(lockIds, tx);
        const lockedMap = new Map(lockedRows.map((r) => [r.id, r]));

        const preparedFields = await this.cfRegistry.prepareCreate(
          {
            target: { kind: 'resource_type', id: type.id },
            input: body.customFields ?? {},
            authorId: user.id,
            actor: user,
          },
          tx,
        );
        assertRequiredFormSlots(parseResourceTypeForm(type.formJson), preparedFields);

        // Один запрос занятости на весь диапазон серии вместо N+1 внутри FOR UPDATE-транзакции.
        const minStart = new Date(occurrences[0]!.startsAt);
        const lastEndRaw = occurrences[occurrences.length - 1]!.endsAt;
        const maxEnd = lastEndRaw ? new Date(lastEndRaw) : null;
        const busyRows = await this.bookingsRepo.findBusyInRange(
          lockIds,
          minStart,
          maxEnd,
          undefined,
          tx,
        );
        const busyByRes = groupBusyByResource(busyRows);

        const planned: PlannedBookingOccurrence[] = [];
        const skippedDates: string[] = [];

        for (const occ of occurrences) {
          const occStart = new Date(occ.startsAt);
          const occEnd = occ.endsAt ? new Date(occ.endsAt) : null;
          conflictRef.current = {
            startsAt: occStart,
            endsAt: occEnd,
            primaryIds,
            linkedIds: needLinked ? linkedIds : [],
          };

          const usedByRes = usedSlotsForInterval(busyByRes, lockIds, occStart, occEnd);
          const { primary: chosenPrimary, linked: chosenLinked } = pickFreeResourcePair({
            primaryIds,
            linkedIds,
            needLinked,
            lockedMap,
            usedByRes,
          });

          if (!chosenPrimary || (needLinked && !chosenLinked)) {
            if (conflictPolicy === 'skip') {
              skippedDates.push(occ.startsAt);
              continue;
            }
            throw new BookingSlotConflictSignal(
              occStart,
              occEnd,
              primaryIds,
              needLinked ? linkedIds : [],
            );
          }

          // Автоподтверждение: владелец связанного ресурса НЕ обходит согласование основного типа.
          const status = resolveInitialBookingStatus({
            access: this.access,
            actor,
            viewer,
            linkedViewer,
            typeRequiresApproval: type.requiresApproval,
            linkedRequiresApproval: needLinked && Boolean(linkedType?.requiresApproval),
            primaryOwnerId: chosenPrimary.ownerUserId,
            linkedOwnerId: chosenLinked?.ownerUserId ?? null,
          });

          recordBusySlot(busyByRes, chosenPrimary.id, occStart, occEnd, chosenPrimary.slot);
          if (chosenLinked) {
            recordBusySlot(busyByRes, chosenLinked.id, occStart, occEnd, chosenLinked.slot);
          }
          planned.push({ occStart, occEnd, primary: chosenPrimary, linked: chosenLinked, status });
        }

        if (planned.length === 0) {
          throw new BookingSlotConflictSignal(
            new Date(body.startsAt),
            body.endsAt ? new Date(body.endsAt) : null,
            primaryIds,
            needLinked ? linkedIds : [],
          );
        }

        const { firstParentId, seriesId, parentRows } = await persistBookingBatch(
          this.bookingsRepo,
          tx,
          { body, userId: user.id, holderUserId, planned, preparedFields },
        );
        const first = (await this.bookingsRepo.findById(firstParentId, tx))!;
        await syncReturnRemindersFromCreateRowsTx(tx, this.reminders, parentRows);
        const approvalManagers = await resolvePendingApprovalManagers({
          first,
          type,
          linkedType,
          access: this.access,
          tx,
        });

        await this.events.emit(
          tx,
          RESOURCE_EVENTS.BOOKING_CREATED,
          buildBookingCreatedPayload(first, {
            seriesId,
            occurrencesCount: planned.length,
            approvalManagerUserIds: approvalManagers,
          }),
          { actorId: user.id, aggregateType: 'resource_booking', aggregateId: first.id },
        );

        return { first, createdCount: planned.length, skippedDates };
      });

      const booking = await this.presenter.presentOne(result.first, user, actor);
      return { booking, createdCount: result.createdCount, skippedDates: result.skippedDates };
    } catch (err) {
      const ctx =
        err instanceof BookingSlotConflictSignal
          ? {
              startsAt: err.conflictStartsAt,
              endsAt: err.conflictEndsAt,
              primaryIds: err.candidateIds,
              linkedIds: err.linkedIds,
            }
          : isExclusionViolation(err)
            ? conflictRef.current
            : null;
      if (ctx) {
        const report = await this.presenter.buildConflictReport({
          candidateResourceIds: ctx.primaryIds,
          linkedCandidateIds: ctx.linkedIds,
          startsAt: ctx.startsAt,
          endsAt: ctx.endsAt,
          actor,
        });
        throw bookingConflictException(report.conflicts, report.suggestedSlots);
      }
      throw err;
    }
  }
}
