// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { NotificationKindIcon } from './notification-kind-icon.js';

afterEach(cleanup);

describe('иконка вида системного уведомления (#1110)', () => {
  it('«правило отключено» — свой знак вместо аватара-заглушки', () => {
    const { container } = render(<NotificationKindIcon kind="rule_disabled" />);
    expect(container.querySelector('svg')).toBeTruthy();
  });

  it('прочие виды — знака нет (показывается аватар-заглушка)', () => {
    const { container } = render(<NotificationKindIcon kind="step_notice" />);
    expect(container.innerHTML).toBe('');
  });
});
