// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { notificationKindSchema } from '@nodus/contracts';

import { NotificationKindGlyph, NotificationKindIcon } from './notification-kind-icon.js';

afterEach(cleanup);

describe('иконки видов уведомлений (#1110, #1626)', () => {
  it('каждый из всех типов уведомлений имеет собственную иконку вместо заглушки N', () => {
    for (const kind of notificationKindSchema.options) {
      const { container, unmount } = render(<NotificationKindIcon kind={kind} />);
      expect(container.querySelector(`[data-kind-icon="${kind}"]`)).toBeTruthy();
      expect(container.querySelector('svg')).toBeTruthy();
      unmount();
    }
  });

  it('компактный глиф для строки причины рендерится для любого вида', () => {
    const { container } = render(<NotificationKindGlyph kind="task.deadline_changed" />);
    expect(container.querySelector('svg')).toBeTruthy();
  });
});
