import { useCallback, useState } from 'react';

import { openCardViaBridge, openKbPageViaBridge } from '../../lib/card-bridge.js';

/**
 * Открывает карточку сущности в стеке слайдеров (ADR-0009) при клике по строке
 * Drill-down («Показать записи») или табличного виджета дашборда (#1466).
 */
export function openDashboardEntityCard(entityKind: string, id: string): void {
  if (!id) return;
  switch (entityKind) {
    case 'task':
      openCardViaBridge({ kind: 'task', id });
      break;
    case 'project':
      openCardViaBridge({ kind: 'project', id });
      break;
    case 'letter':
      openCardViaBridge({ kind: 'letter', id });
      break;
    case 'user':
    case 'employee':
      openCardViaBridge({ kind: 'employee', id });
      break;
    case 'counterparty':
      openCardViaBridge({ kind: 'counterparty', id });
      break;
    case 'kb_page':
      openKbPageViaBridge(id);
      break;
    default:
      break;
  }
}

/**
 * Объединяет подписанные URL изображений (`mediaUrls`), пришедшие с сервера
 * в `GET /home/dashboard` или `GET /reports/:id`, с локальным кэшем свежезагруженных
 * изображений (сразу после `uploadMedia`, до сохранения документа).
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
      localUrls[fileId] ?? serverMediaUrls?.[fileId] ?? `/api/v1/files/${fileId}/content`,
    [localUrls, serverMediaUrls],
  );

  return {
    resolveFileUrl,
    uploadMedia: rawUpload ? uploadMedia : undefined,
  };
}
