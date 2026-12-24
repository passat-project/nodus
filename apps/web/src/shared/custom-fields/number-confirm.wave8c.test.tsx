import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { ApiError } from '../api-client.js';
import { nextSessionEpoch } from '../lib/session-epoch.js';
import { resetSessionState } from '../session-reset.js';
import {
  isNumberConfirmCancelled,
  useNumberConfirmStore,
  withEmptyNumberConfirm,
} from './number-confirm.js';

/** Детали ошибки незаполненного сегмента номера для unit-тестов. */
const EMPTY_SEGMENT_DETAILS = {
  fieldId: '11111111-1111-4111-8111-111111111111',
  fieldName: 'Рег. номер',
  example: '2026/-001',
  segments: [{ fieldNumber: 1, source: 'self' as const, name: 'Код проекта' }],
};

/** Проверки изоляции диалога подтверждения номера при сбросе и смене сессии (W10-03). */
describe('number-confirm session isolation (W10-03)', () => {
  it('resetSessionState закрывает диалог и отменяет withEmptyNumberConfirm без повторного запуска', async () => {
    const run = vi.fn(async (confirmed: boolean) => {
      if (!confirmed) {
        throw new ApiError(ErrorCode.NUMBER_SEGMENT_EMPTY, 'empty', 409, EMPTY_SEGMENT_DETAILS);
      }
      return 'should-not-run';
    });

    const promise = withEmptyNumberConfirm(run);
    await vi.waitFor(() => {
      expect(useNumberConfirmStore.getState().request).not.toBeNull();
    });

    resetSessionState('user-a');

    await expect(promise).rejects.toSatisfy(isNumberConfirmCancelled);
    expect(useNumberConfirmStore.getState().request).toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(false);
  });

  it('смена эпохи сессии до подтверждения отменяет операцию даже при положительном ответе', async () => {
    const run = vi.fn(async (confirmed: boolean) => {
      if (!confirmed) {
        throw new ApiError(ErrorCode.NUMBER_SEGMENT_EMPTY, 'empty', 409, EMPTY_SEGMENT_DETAILS);
      }
      return 'should-not-run';
    });

    const promise = withEmptyNumberConfirm(run);
    await vi.waitFor(() => {
      expect(useNumberConfirmStore.getState().request).not.toBeNull();
    });

    nextSessionEpoch();
    useNumberConfirmStore.getState().answer(true);

    await expect(promise).rejects.toSatisfy(isNumberConfirmCancelled);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
