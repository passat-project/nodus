import { randomUUID } from 'node:crypto';
import { Inject, Injectable, forwardRef } from '@nestjs/common';
import {
  DEFAULT_CALENDAR_TIMEZONE,
  ErrorCode,
  RESOURCE_BOOKING_LIMITS,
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
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { CalendarAccessService, parseResourceTypeForm } from '../calendar-access.service.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import { BookingAvailabilityService } from './booking-availability.service.js';
import {
  assertRequiredFormSlots,
  bookingConflictException,
  isExclusionViolation,
} from './booking-conflict.helpers.js';
import { BookingPresenterService } from './booking-presenter.service.js';
import {
  buildBookingCreatedPayload,
  expandBookingOccurrences,
  pickFreeResourcePair,
} from './booking-slot-picker.helper.js';
import {
  ResourceBookingsRepository,
  type BookingWithRelations,
} from './resource-bookings.repository.js';

/** Внутренний сигнал отката транзакции при занятости слота (до сбора `conflicts` вне tx). */
class BookingSlotConflictSignal extends Error {
  constructor(
    public readonly conflictStartsAt: Date,
    public readonly conflictEndsAt: Date | null,
    public readonly candidateIds: string[],
    public readonly linkedIds: string[],
  ) {
    super('booking_slot_conflict');
  }
}

/**
 * Основной сервис бронирований ресурсов (#470, Р3/Р4/Р7):
 * - `list` / `getById`;
 * - `create` (одиночные, парные «Авто + Водитель», «Любой свободный», серии `expandRecurrence`,
 *   `ORDER BY id ASC FOR UPDATE` + перехват `23P01` с маскировкой конфликтов).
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
  ) {}

  /** Список бронирований в окне `[from, to]` (ограничение ширины окна `maxWindowDays`). */
  async list(
    user: AuthUser,
    query: ListResourceBookingsQuery,
  ): Promise<{ items: ResourceBooking[] }> {
    const from = new Date(query.from);
    const to = new Date(query.to);
    if (to <= from) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Параметр to должен быть позже from');
    }
    const maxMs = RESOURCE_BOOKING_LIMITS.maxWindowDays * 86_400_000;
    if (to.getTime() - from.getTime() > maxMs) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Слишком широкий период выборки');
    }
    const rows = await this.bookingsRepo.findInWindow({
      from,
      to,
      typeId: query.typeId,
      resourceId: query.resourceId,
      holderUserId: query.holderUserId,
      ownerUserId: query.ownerUserId,
      includeCancelled: query.includeCancelled ?? false,
    });
    return { items: await this.presenter.presentMany(rows, user) };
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
        const { type, primaryIds, linkedIds } = await this.availability.resolveCandidates(
          body.selection,
          withLinked,
          body.linkedResourceId,
          tx,
        );
        const viewer = this.access.viewerFor(type.accessJson, actor);
        if (!viewer.canBook) {
          throw new DomainException(
            ErrorCode.FORBIDDEN,
            'Нет прав на бронирование ресурсов этого типа',
          );
        }
        if (body.endsAt === null && !type.allowOpenEnded) {
          throw new DomainException(
            ErrorCode.RESOURCE_OPEN_ENDED_NOT_ALLOWED,
            'Бессрочная выдача запрещена для этого типа ресурса',
          );
        }
        const holderUserId = body.holderUserId ?? user.id;
        if (holderUserId !== user.id && !viewer.canManageResources && !actor.canManageAll) {
          throw new DomainException(
            ErrorCode.FORBIDDEN,
            'Оформлять бронь на другого сотрудника могут только ответственные за ресурсы',
          );
        }

        const needLinked = Boolean(withLinked && type.linkedResourceTypeId);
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

        const created: BookingWithRelations[] = [];
        const skippedDates: string[] = [];
        let seriesId: string | null = null;

        for (const occ of occurrences) {
          const occStart = new Date(occ.startsAt);
          const occEnd = occ.endsAt ? new Date(occ.endsAt) : null;
          conflictRef.current = {
            startsAt: occStart,
            endsAt: occEnd,
            primaryIds,
            linkedIds: needLinked ? linkedIds : [],
          };

          const overlapping = await this.bookingsRepo.findOverlappingActive(
            { resourceIds: lockIds, startsAt: occStart, endsAt: occEnd },
            tx,
          );
          const usedByRes = new Map<string, Set<number>>();
          for (const ov of overlapping) {
            const set = usedByRes.get(ov.resourceId) ?? new Set<number>();
            set.add(ov.slotIndex);
            usedByRes.set(ov.resourceId, set);
          }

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

          if (body.recurrence && !seriesId && occEnd) {
            seriesId = randomUUID();
            await this.bookingsRepo.createSeries(
              {
                id: seriesId,
                resourceId: chosenPrimary.id,
                linkedResourceId: chosenLinked?.id ?? null,
                holderUserId,
                createdById: user.id,
                recurrenceJson: body.recurrence as unknown as Prisma.InputJsonValue,
                timezone: DEFAULT_CALENDAR_TIMEZONE,
                startsAt: occStart,
                durationMinutes: Math.max(
                  1,
                  Math.round((occEnd.getTime() - occStart.getTime()) / 60_000),
                ),
                untilAt: body.recurrence.until ? new Date(body.recurrence.until) : null,
              },
              tx,
            );
          }

          const canAutoApprove = this.access.canDecide({
            actor,
            viewer,
            resourceOwnerId: chosenPrimary.ownerUserId,
            linkedResourceOwnerId: chosenLinked?.ownerUserId ?? null,
          });
          const status = type.requiresApproval && !canAutoApprove ? 'pending' : 'confirmed';
          const parentId = randomUUID();

          const parentRow = await this.bookingsRepo.createBooking(
            {
              id: parentId,
              resourceId: chosenPrimary.id,
              seriesId,
              holderUserId,
              createdById: user.id,
              title: body.title.trim(),
              comment: body.comment ?? null,
              startsAt: occStart,
              endsAt: occEnd,
              slotIndex: chosenPrimary.slot,
              status,
              hideDetails: body.hideDetails ?? false,
              customFields: preparedFields as unknown as Prisma.InputJsonValue,
            },
            tx,
          );

          if (chosenLinked) {
            await this.bookingsRepo.createBooking(
              {
                id: randomUUID(),
                resourceId: chosenLinked.id,
                seriesId,
                linkedParentBookingId: parentId,
                holderUserId,
                createdById: user.id,
                title: body.title.trim(),
                comment: body.comment ?? null,
                startsAt: occStart,
                endsAt: occEnd,
                slotIndex: chosenLinked.slot,
                status,
                hideDetails: body.hideDetails ?? false,
                customFields: {},
              },
              tx,
            );
          }
          created.push(parentRow);
        }

        if (created.length === 0) {
          throw new BookingSlotConflictSignal(
            new Date(body.startsAt),
            body.endsAt ? new Date(body.endsAt) : null,
            primaryIds,
            needLinked ? linkedIds : [],
          );
        }

        const first = (await this.bookingsRepo.findById(created[0]!.id, tx))!;
        const childOwnerId = first.linkedChildBookings[0]?.resource.ownerUserId ?? null;
        const approvalManagers =
          first.status === 'pending' && !first.resource.ownerUserId && !childOwnerId
            ? await this.access.resolveApprovalManagerUserIds(type.accessJson, tx)
            : undefined;

        await this.events.emit(
          tx,
          RESOURCE_EVENTS.BOOKING_CREATED,
          buildBookingCreatedPayload(first, {
            seriesId,
            occurrencesCount: created.length,
            approvalManagerUserIds: approvalManagers,
          }),
          { actorId: user.id, aggregateType: 'resource_booking', aggregateId: first.id },
        );

        return { first, createdCount: created.length, skippedDates };
      });

      const booking = await this.presenter.presentOne(result.first, user, actor);
      return { booking, createdCount: result.createdCount, skippedDates: result.skippedDates };
    } catch (err) {
      if (err instanceof BookingSlotConflictSignal) {
        const report = await this.presenter.buildConflictReport({
          candidateResourceIds: err.candidateIds,
          linkedCandidateIds: err.linkedIds,
          startsAt: err.conflictStartsAt,
          endsAt: err.conflictEndsAt,
          actor,
        });
        throw bookingConflictException(report.conflicts, report.suggestedSlots);
      }
      if (isExclusionViolation(err) && conflictRef.current) {
        const ctx = conflictRef.current;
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
