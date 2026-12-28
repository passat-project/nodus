// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';

import { TaskCreateBodyAlerts } from './task-create-dialog-parts.js';

afterEach(cleanup);

const EMPTY_NOTICE = { names: [], canFix: false };

describe('TaskCreateBodyAlerts (#1978)', () => {
  it('держит зарезервированный слот min-h-5 при отсутствии ошибок и подсказок (Δh = 0px)', () => {
    const { container, rerender } = render(
      <TaskCreateBodyAlerts
        failure={null}
        notice={EMPTY_NOTICE}
        pastDateKeys={[]}
        missingCount={1}
        missingText="Трудозатраты"
      />,
    );
    const slot = container.querySelector('[data-task-create-alerts] .min-h-5');
    expect(slot).toBeTruthy();
    expect(screen.getByText(ui.taskCreate.missing, { exact: false })).toBeTruthy();

    rerender(
      <TaskCreateBodyAlerts
        failure={null}
        notice={EMPTY_NOTICE}
        pastDateKeys={[]}
        missingCount={0}
        missingText=""
      />,
    );
    expect(container.querySelector('[data-task-create-alerts] .min-h-5')).toBeTruthy();
    expect(screen.queryByText(ui.taskCreate.missing, { exact: false })).toBeNull();
  });

  it('отображает ошибку даты в прошлом и серверную ошибку', () => {
    render(
      <TaskCreateBodyAlerts
        failure={{
          message: errorMessages[ErrorCode.STAGE_FIELD_READ_ONLY],
          invalidKeys: new Set(['cf.1']),
          refetchTypes: true,
        }}
        notice={EMPTY_NOTICE}
        pastDateKeys={['deadline']}
        missingCount={0}
        missingText=""
      />,
    );
    expect(screen.getByText(errorMessages[ErrorCode.STAGE_FIELD_READ_ONLY])).toBeTruthy();
    expect(screen.getByText(errorMessages[ErrorCode.PROCESS_TYPE_DATE_IN_PAST])).toBeTruthy();
  });
});
