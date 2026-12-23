import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  CUSTOM_FIELD_EVENTS,
  type AuthUser,
  type CustomFieldValue,
  type FormulaHostKind,
  type FormulaNode,
  type FormulaResponse,
} from '@nodus/contracts';

import { isTransientPgError, withSavepoint } from '../../../core/database/savepoint.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  FORMULA_CELLS,
  type FormulaCellRef,
  type FormulaCells,
  type FormulaRecalcOutcome,
} from '../../custom-fields/ports/formula-cells.port.js';
import { letterAccessOf } from '../access/letter-access.js';
import { letterAudience, LetterFieldsWriter } from './letter-fields.writer.js';
import { LettersQueryService } from './letters-query.service.js';
import { LettersRepository } from './letters.repository.js';

/**
 * Формула ячейки письма (#632, Р10): мутации живут у владельца хоста (I3).
 * Порт `FORMULA_CELLS` проверяет формулу и хранит её, значение материализует
 * штатный писатель письма (Р4) — событие `letter_updated` с ключами `cf.<id>`
 * уезжает обычным путём, а `custom_field.formula_changed` (O4) — адресно
 * видимым письмо. Право — canEdit письма (`letterAccessOf`), как у правки
 * реквизитов: невидимое письмо отвечает 404 без оракула, чужое — 403.
 */
@Injectable()
export class LetterFormulaService {
  private readonly log = new Logger(LetterFormulaService.name);

  /** Потолок синхронного пересчёта в tx PATCH (#632): массовый каскад
   *  остаётся диспетчеру — tx пользователя не удлиняется. */
  private static readonly SYNC_RECALC_LIMIT = 20;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly query: LettersQueryService,
    private readonly repo: LettersRepository,
    private readonly fields: LetterFieldsWriter,
    private readonly eventBus: EventBus,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
  ) {}

  /** Эффективная формула ячейки для редактора: смотреть может любой зритель. */
  async read(user: AuthUser, letterId: string, fieldId: string): Promise<FormulaResponse> {
    await this.query.visibleRow(user, letterId);
    return this.cells.read('letter', letterId, fieldId);
  }

  /** Поставить/заменить свою формулу: проверка → запись → значение. */
  async save(
    user: AuthUser,
    letterId: string,
    fieldId: string,
    ast: FormulaNode,
  ): Promise<FormulaResponse> {
    await this.requireEdit(user, letterId);
    return this.txRunner.run(async (tx) => {
      // Порядок замков как у PATCH карточки: письмо → ячейки. Иначе
      // параллельные «правка значения» и «поставить формулу» берут строки в
      // разном порядке и ловят 40P01 вместо одного исхода (Р5).
      await this.repo.lock(tx, letterId);
      const outcome = await this.cells.save(tx, {
        hostKind: 'letter',
        hostId: letterId,
        fieldId,
        ast,
        actorId: user.id,
        actor: user,
      });
      await this.fields.applyFormulaValues(tx, {
        letterId,
        values: { [fieldId]: outcome.value },
        actorId: user.id,
      });
      await this.emitChanged(tx, user.id, letterId, fieldId, outcome.error !== null);
      return { ast, origin: 'own' as const };
    });
  }

  /** Снять формулу (#660): вычисленное значение очищается — ячейка пуста
   *  или под формулой типа; «снимок» больше не остаётся. */
  async remove(user: AuthUser, letterId: string, fieldId: string): Promise<void> {
    await this.requireEdit(user, letterId);
    await this.txRunner.run(async (tx) => {
      await this.repo.lock(tx, letterId);
      // #658: снятие идемпотентно — нет ячейки, нет ни очистки значения,
      // ни второго события (адресное formula_changed шлём только по факту).
      if ((await this.cells.depthOf('letter', letterId, fieldId, tx)) === null) return;
      await this.cells.remove(tx, { hostKind: 'letter', hostId: letterId, fieldId });
      await this.fields.applyFormulaValues(tx, {
        letterId,
        values: { [fieldId]: null },
        actorId: user.id,
      });
      // BIZ-08: возвращаем материализованное значение формулы привязки типа, если она действует.
      await this.materializeBindings(tx, user.id, letterId);
      await this.emitChanged(tx, user.id, letterId, fieldId, false);
    });
  }

  /**
   * Синхронный пересчёт ячеек письма в транзакции PATCH (#632): ответ
   * мутации несёт свежие значения — обработчик опаздывает на цикл
   * диспетчера, и карточка «отстаёт на шаг». Свыше лимита ячеек — пропуск.
   */
  async recalcAfterValuesChange(
    tx: TransactionClient,
    actorId: string | null,
    letterId: string,
    fieldIds: readonly string[],
  ): Promise<void> {
    const numbers: number[] = [];
    for (const fieldId of fieldIds) {
      const number = await this.cells.numberByDefinitionId(fieldId, tx);
      if (number !== null) numbers.push(number);
    }
    if (numbers.length === 0) return;
    const own = await this.cells.cellsForHost('letter', letterId, tx);
    const dependent = await this.cells.dependentCellsByValues('letter', letterId, numbers, tx);
    const total = new Set([...own, ...dependent].map((cell) => cell.cellId)).size;
    if (total > 0 && total <= LetterFormulaService.SYNC_RECALC_LIMIT) {
      await this.recalcCells(tx, actorId, letterId, numbers, 1);
      return;
    }
    // BIZ-08: даже без собственных ячеек материализуем формулы привязки типа в той же tx.
    await this.materializeBindings(tx, actorId, letterId);
  }

  /** Пересчёт ячеек письма после изменения значений (Р4): общая точка для
   *  обработчиков `letter_updated` / `letter_registered` / удаления атрибута.
   *  Ячейки письма пересчитываются всегда (формула может читать системные
   *  поля — тема, номер, даты), зависимые — по номерам изменённых атрибутов. */
  async recalcCells(
    tx: TransactionClient,
    actorId: string | null,
    letterId: string,
    numbers: readonly number[],
    depth: number,
  ): Promise<void> {
    const dependent =
      numbers.length > 0
        ? await this.cells.dependentCellsByValues('letter', letterId, numbers, tx)
        : [];
    const own = await this.cells.cellsForHost('letter', letterId, tx);
    const seen = new Set(dependent.map((cell) => cell.cellId));
    // Чужие хосты не пишем (I3): ячейка материализуется только в своём письме.
    const all = [...dependent, ...own.filter((cell) => !seen.has(cell.cellId))].filter(
      (cell) => cell.hostKind === 'letter' && cell.hostId === letterId,
    );
    if (all.length === 0) {
      await this.materializeBindings(tx, actorId, letterId);
      return;
    }
    await this.repo.lock(tx, letterId);
    const patch: Record<string, CustomFieldValue | null> = {};
    const changedCells: Array<{ fieldId: string; value: CustomFieldValue | null }> = [];
    const errorChanges: Array<{ fieldId: string; hasError: boolean }> = [];
    for (const cell of all) {
      const outcome = await this.recalcOrNull(tx, cell, depth);
      if (!outcome) continue;
      // При `cycle` очищаем JSONB и шлём `FORMULA_CHANGED`, не глотая `silent: true`.
      if (outcome.silent && outcome.error?.code !== 'cycle') continue;
      if (outcome.changed) {
        patch[cell.fieldId] = outcome.value;
        changedCells.push({ fieldId: cell.fieldId, value: outcome.value });
      }
      if (outcome.errorChanged) {
        errorChanges.push({ fieldId: cell.fieldId, hasError: outcome.error !== null });
      }
    }
    const failed = await this.applyLetterBatch(tx, letterId, actorId, patch, changedCells);
    for (const change of errorChanges) {
      if (failed.has(change.fieldId)) continue;
      await this.emitChanged(tx, actorId, letterId, change.fieldId, change.hasError);
    }
    // BIZ-08: материализуем формулы привязки типа письма в JSONB.
    await this.materializeBindings(tx, actorId, letterId);
  }

  /** Записывает изменившиеся формулы письма одним батчем (с поштучным fallback под SAVEPOINT). */
  private async applyLetterBatch(
    tx: TransactionClient,
    letterId: string,
    actorId: string | null,
    patch: Record<string, CustomFieldValue | null>,
    changedCells: readonly { fieldId: string; value: CustomFieldValue | null }[],
  ): Promise<Set<string>> {
    const failed = new Set<string>();
    if (changedCells.length === 0) return failed;
    try {
      await withSavepoint(tx, `lf_b_${letterId.slice(0, 8)}`, () =>
        this.fields.applyFormulaValues(tx, { letterId, values: patch, actorId }),
      );
      return failed;
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      if (changedCells.length === 1) {
        failed.add(changedCells[0]!.fieldId);
        this.log.warn(
          `Формула письма ${letterId}/${changedCells[0]!.fieldId} не записана: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return failed;
      }
    }
    for (const item of changedCells) {
      try {
        await withSavepoint(tx, `lf_${item.fieldId.slice(0, 8)}`, () =>
          this.fields.applyFormulaValues(tx, {
            letterId,
            values: { [item.fieldId]: item.value },
            actorId,
          }),
        );
      } catch (error) {
        if (isTransientPgError(error)) throw error;
        failed.add(item.fieldId);
        this.log.warn(
          `Формула письма ${letterId}/${item.fieldId} не записана: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return failed;
  }

  /** Материализация формул привязки (`default_formula`) письма внутри SAVEPOINT (BIZ-08). */
  async materializeBindings(
    tx: TransactionClient,
    actorId: string | null,
    letterId: string,
    placeId?: string | null,
  ): Promise<void> {
    if (!this.cells.computeBindingValues) return;
    await this.repo.lock(tx, letterId);
    let computed;
    try {
      computed = await withSavepoint(tx, `lbc_${letterId.slice(0, 8)}`, () =>
        this.cells.computeBindingValues!(tx, 'letter', letterId, {
          ...(placeId !== undefined ? { placeId } : {}),
        }),
      );
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      this.log.warn(
        `Формулы типа письма ${letterId} не вычислены: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return;
    }
    if (computed.changedFields.length === 0) return;
    try {
      await withSavepoint(tx, `lbf_${letterId.slice(0, 8)}`, () =>
        this.fields.applyFormulaValues(tx, { letterId, values: computed.values, actorId }),
      );
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      this.log.warn(
        `Формулы типа письма ${letterId} не записаны: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Пересчёт ячейки с изоляцией сбоя внутри SAVEPOINT (W10-01): падение SQL
   * не отравляет транзакцию (`25P02`), а `40P01`/`55P03` пробрасываются наверх.
   */
  private async recalcOrNull(
    tx: TransactionClient,
    cell: FormulaCellRef,
    depth: number,
  ): Promise<FormulaRecalcOutcome | null> {
    try {
      return await withSavepoint(tx, `lfr_${cell.fieldId.slice(0, 8)}`, () =>
        this.cells.recalc(tx, cell, depth),
      );
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      this.log.warn(
        `Формула письма ${cell.hostId}/${cell.fieldId} не пересчитана: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  /** Право правки письма (как у PATCH реквизитов): канцелярия. Невидимое
   *  письмо — 404 без оракула (проверка видимости идёт первой). */
  private async requireEdit(user: AuthUser, letterId: string) {
    const row = await this.query.visibleRow(user, letterId);
    if (!letterAccessOf(user, row, false).canEdit) {
      throw DomainException.forbidden('Letter edit not allowed');
    }
    return row;
  }

  /** Адресное событие формулы (O4): без значений, только состояние ошибки. */
  private async emitChanged(
    tx: TransactionClient,
    actorId: string | null,
    letterId: string,
    fieldId: string,
    hasError: boolean,
  ): Promise<void> {
    const row = await this.repo.findDetailById(letterId, tx);
    if (!row) return;
    const participants = (await this.repo.participants(letterId, tx)).map(
      (participant) => participant.userId,
    );
    await this.eventBus.emit(
      tx,
      CUSTOM_FIELD_EVENTS.FORMULA_CHANGED,
      {
        hostKind: 'letter' satisfies FormulaHostKind,
        hostId: letterId,
        fieldId,
        hasError,
        audience: letterAudience(row, participants),
      },
      { actorId: actorId ?? undefined, aggregateType: 'letter', aggregateId: letterId },
    );
  }
}
