// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  registerCardBridge,
  registerKbPageBridge,
  registerKbSpaceBridge,
  openKbSpaceViaBridge,
} from '../../lib/card-bridge.js';
import { openDashboardEntityCard, useSignedMediaUrls } from './use-signed-media-urls.js';

describe('openDashboardEntityCard и useSignedMediaUrls (#1466)', () => {
  it('openDashboardEntityCard открывает карточки в стеке слайдеров и статьи БЗ по типу сущности', () => {
    const onCard = vi.fn();
    const onKb = vi.fn();
    const unsubCard = registerCardBridge(onCard);
    const unsubKb = registerKbPageBridge(onKb);
    try {
      openDashboardEntityCard('task', 't-1');
      openDashboardEntityCard('project', 'p-1');
      openDashboardEntityCard('letter', 'l-1');
      openDashboardEntityCard('user', 'u-1');
      openDashboardEntityCard('counterparty', 'c-1');
      openDashboardEntityCard('kb_page', 'kb-1');
      openDashboardEntityCard('task', '');

      expect(onCard).toHaveBeenCalledWith({ kind: 'task', id: 't-1' }, undefined);
      expect(onCard).toHaveBeenCalledWith({ kind: 'project', id: 'p-1' }, undefined);
      expect(onCard).toHaveBeenCalledWith({ kind: 'letter', id: 'l-1' }, undefined);
      expect(onCard).toHaveBeenCalledWith({ kind: 'employee', id: 'u-1' }, undefined);
      expect(onCard).toHaveBeenCalledWith({ kind: 'counterparty', id: 'c-1' }, undefined);
      expect(onKb).toHaveBeenCalledWith('kb-1', undefined);
      expect(onCard).toHaveBeenCalledTimes(5);
    } finally {
      unsubCard();
      unsubKb();
    }
  });

  it('registerKbSpaceBridge и openKbSpaceViaBridge маршрутизируют переход к пространству БЗ (#1543)', () => {
    const onSpace = vi.fn();
    const unsubSpace = registerKbSpaceBridge(onSpace);
    try {
      openKbSpaceViaBridge('space-1');
      expect(onSpace).toHaveBeenCalledWith('space-1');
    } finally {
      unsubSpace();
    }
    openKbSpaceViaBridge('space-2');
    expect(onSpace).toHaveBeenCalledTimes(1);
  });

  it('useSignedMediaUrls отдаёт серверные подписанные URL и кэширует URL свежезагруженных файлов', async () => {
    const upload = vi.fn().mockResolvedValue({
      fileId: 'f-new',
      url: '/api/v1/files/f-new/content?exp=200&sig=fresh',
    });
    const { result } = renderHook(() =>
      useSignedMediaUrls({ 'f-srv': '/api/v1/files/f-srv/content?exp=100&sig=srv' }, upload),
    );

    expect(result.current.resolveFileUrl('f-srv')).toBe(
      '/api/v1/files/f-srv/content?exp=100&sig=srv',
    );
    expect(result.current.resolveFileUrl('f-unknown')).toBe('/api/v1/files/f-unknown/content');

    const file = new File(['abc'], 'photo.png', { type: 'image/png' });
    await act(async () => {
      await result.current.uploadMedia?.(file);
    });
    expect(result.current.resolveFileUrl('f-new')).toBe(
      '/api/v1/files/f-new/content?exp=200&sig=fresh',
    );
  });
});
