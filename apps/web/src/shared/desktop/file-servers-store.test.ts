import { afterEach, describe, expect, it } from 'vitest';

import { resetSessionState } from '../session-reset.js';
import { useFileServersStore } from './file-servers-store.js';

describe('useFileServersStore (W14-18)', () => {
  afterEach(() => {
    useFileServersStore.getState().reset();
  });

  it('resetSessionState очищает список серверов и флаг loaded', () => {
    useFileServersStore.getState().setServers(['\\\\FS01\\Projects']);
    expect(useFileServersStore.getState()).toMatchObject({
      servers: ['\\\\FS01\\Projects'],
      loaded: true,
    });

    resetSessionState('user-1');

    expect(useFileServersStore.getState()).toMatchObject({
      servers: [],
      loaded: false,
    });
  });
});
