import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { LetterPressController } from './letter-press.controller.js';

/**
 * Контроллер сбора отметок письма (#463): видимость письма до порта, категория
 * `letter`, тело окна — в порт, ответ — карточка с кнопками; невидимое письмо
 * — 404 без оракула; внешний нажавший после кворума получает 200 с итогом.
 */

const USER = { id: 'u1', permissions: [] } as never;
const LETTER = { id: 'l1', press: null };
const RESULT = { letter: LETTER, transitions: [] };

function setup(row: Record<string, unknown> = { id: 'l1', registeredAt: new Date() }) {
  const press = {
    submit: vi.fn(async () => null),
    withdraw: vi.fn(async () => null),
    latestView: vi.fn(async () => null),
    returnEntries: vi.fn(async () => null),
    excludeEntries: vi.fn(async () => null),
  };
  const query = {
    visibleRow: vi.fn(async () => row),
    detail: vi.fn(async () => LETTER),
  };
  const transitions = { available: vi.fn(async () => []) };
  const controller = new LetterPressController(
    press as never,
    query as never,
    transitions as never,
  );
  return { controller, press, query, transitions };
}

describe('LetterPressController (#463)', () => {
  it('submit/withdraw проверяют видимость письма и отдают карточку с кнопками', async () => {
    const { controller, press, query, transitions } = setup();
    await expect(controller.submit(USER, 'l1', {})).resolves.toEqual(RESULT);
    expect(query.visibleRow).toHaveBeenCalledWith(USER, 'l1');
    expect(press.submit).toHaveBeenCalledWith(USER, 'letter', 'l1', {});

    await expect(controller.withdraw(USER, 'l1')).resolves.toEqual(RESULT);
    expect(press.withdraw).toHaveBeenCalledWith(USER, 'letter', 'l1');
    expect(transitions.available).toHaveBeenCalledWith(USER, 'l1');
  });

  it('return/exclude идут в порт сбора с причиной', async () => {
    const { controller, press } = setup();
    const body = { userIds: ['u2'], reason: 'Перечитайте пункт 2' };
    await expect(controller.returnSelected(USER, 'l1', body)).resolves.toEqual(RESULT);
    expect(press.returnEntries).toHaveBeenCalledWith(USER, 'letter', 'l1', body);
    await expect(controller.excludeSelected(USER, 'l1', body)).resolves.toEqual(RESULT);
    expect(press.excludeEntries).toHaveBeenCalledWith(USER, 'letter', 'l1', body);
  });

  it('невидимое письмо — 404 без оракула, порт не вызывается', async () => {
    const { controller, press, query } = setup();
    query.visibleRow.mockRejectedValueOnce(
      new DomainException(ErrorCode.NOT_FOUND, 'Letter not found'),
    );
    await expect(controller.submit(USER, 'l1', {})).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(press.submit).not.toHaveBeenCalled();
  });

  it('незарегистрированное письмо: потеря видимости после кворума — 200 с итогом', async () => {
    const { controller, press, query } = setup({ id: 'l1', registeredAt: null });
    const completed = { id: 'r1', completed: true } as never;
    press.latestView.mockResolvedValueOnce(completed);
    query.detail
      .mockResolvedValueOnce(LETTER)
      .mockRejectedValueOnce(new DomainException(ErrorCode.NOT_FOUND, 'Letter not found'));

    await expect(controller.submit(USER, 'l1', {})).resolves.toEqual({
      letter: { ...LETTER, press: completed },
      transitions: [],
    });
    expect(press.latestView).toHaveBeenCalledWith('u1', 'letter', 'l1');
  });
});
