import { useCallback, useState } from 'react';

import { openCardViaBridge, openKbPageViaBridge } from '../../lib/card-bridge.js';

/**
 * Открывает карточку сущности в стеке слайдеров (ADR-0009) при клике по строке
 * Drill-down («Показать записи») или табличного виджета дашборда (#1466).
 * Возвращает `true`, если карточка открыта через bridge, и `false` — чтобы хост мог выполнить fallback на `route`.
 */
export function openDashboardEntityCard(entityKind: string, id: string): boolean {
  if (!id) return false;
  switch (entityKind) {
    case 'task':
      openCardViaBridge({ kind: 'task', id });
      return true;
    case 'project':
      openCardViaBridge({ kind: 'project', id });
      return true;
    case 'letter':
      openCardViaBridge({ kind: 'letter', id });
      return true;
    case 'user':
    case 'employee':
      openCardViaBridge({ kind: 'employee', id });
      return true;
    case 'counterparty':
      openCardViaBridge({ kind: 'counterparty', id });
      return true;
    case 'kb_page':
      openKbPageViaBridge(id);
      return true;
    default:
      return false;
  }
}

/**
 * Объединяет подписанные URL изображений (`mediaUrls`), пришедшие с сервера
 * в `GET /home/dashboard` или `GET /reports/:id`, с локальным кэшем свежезагруженных
 * изображений (сразу после `uploadMedia`, до сохранения документа).
 * Приоритет у свежих серверных `serverMediaUrls`, чтобы протухший локальный URL не перекрывал обновление.
 */
export function useSignedMediaUrls(
  serverMediaUrls: Record<string, string> | undefined,
  rawUpload?: (file: File) => Promise<{ fileId: string; url: string }>,
) {
  const [localUrls, setLocalUrls] = useState<Record<string, string>>({});

  const uploadMedia = useCallback(
    async (file: File) => {
      if (!rawUpload) throw new Error('uploadMedia is unavailable');
      const res = await rawUpload(file);
      if (res.fileId && res.url) {
        setLocalUrls((prev) => ({ ...prev, [res.fileId]: res.url }));
      }
      return res;
    },
    [rawUpload],
  );

  const resolveFileUrl = useCallback(
    (fileId: string) =>
      serverMediaUrls?.[fileId] ?? localUrls[fileId] ?? `/api/v1/files/${fileId}/content`,
    [localUrls, serverMediaUrls],
  );

  return {
    resolveFileUrl,
    uploadMedia: rawUpload ? uploadMedia : undefined,
  };
}
