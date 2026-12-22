// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { resetSessionState } from '../session-reset.js';
import { useViewerStore } from './viewer-store.js';

/**
 * #1005, #1709: снимок триггера делается при открытии; `close()` и `resetSessionState()`
 * очищают `target` и `returnFocus`, не удерживая DOM-ссылку и подписанные URL после выхода.
 */
describe('viewer-store: возврат фокуса и сброс сессии', () => {
  afterEach(() => {
    useViewerStore.setState({ target: null, returnFocus: null });
    document.body.innerHTML = '';
  });

  it('open запоминает активный элемент, close очищает target и returnFocus (#1709)', () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'открыть';
    document.body.append(trigger);
    trigger.focus();

    useViewerStore.getState().open({
      fileId: '00000000-0000-4000-8000-000000000001',
      name: 'ролик.mp4',
      mime: 'video/mp4',
      size: 1000,
      url: '/files/roll.mp4',
    });

    expect(useViewerStore.getState().returnFocus).toBe(trigger);
    useViewerStore.getState().close();
    expect(useViewerStore.getState().target).toBeNull();
    expect(useViewerStore.getState().returnFocus).toBeNull();
  });

  it('resetSessionState закрывает просмотрщик и стирает подписанный URL (#1709)', () => {
    useViewerStore.getState().open({
      fileId: '00000000-0000-4000-8000-000000000002',
      name: 'секрет.pdf',
      mime: 'application/pdf',
      size: 5000,
      url: '/api/v1/files/secret/content?sig=abc',
    });
    expect(useViewerStore.getState().target).not.toBeNull();

    resetSessionState('00000000-0000-4000-8000-000000000099');
    expect(useViewerStore.getState().target).toBeNull();
    expect(useViewerStore.getState().returnFocus).toBeNull();
  });
});
