// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ComposerSendButton } from './composer-send-button.js';

afterEach(cleanup);

/**
 * Проверка регрессии #2039 (QA-49): клик по «Остановить» внутри `<form>` при синхронном
 * переключении `running: true → false` не должен переиспользовать DOM-кнопку как
 * `type="submit"` и провоцировать повторную отправку формы.
 */
describe('ComposerSendButton — кнопка «Остановить» не сабмитит форму (#2039)', () => {
  it('синхронное выключение running внутри onStop не вызывает onSubmit родительской формы', () => {
    const onSubmit = vi.fn();
    const onStopSpy = vi.fn();

    function Harness() {
      const [running, setRunning] = useState(true);
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
        >
          <ComposerSendButton
            sendVisible
            editing={false}
            align=""
            running={running}
            stopLabel="Остановить"
            alwaysVisible
            onStop={() => {
              onStopSpy();
              setRunning(false);
            }}
          />
        </form>
      );
    }

    render(<Harness />);
    const stopBtn = screen.getByRole('button', { name: 'Остановить' });
    fireEvent.click(stopBtn);

    expect(onStopSpy).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Остановить' })).toBeNull();
  });
});
