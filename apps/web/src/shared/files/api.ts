import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type {
  FileViewResponse,
  OfficeConfig,
  OfficeSession,
  OfficeTheme,
  OfficeVersionList,
} from '@nodus/contracts';

import { api } from '../api-client.js';

/** Ключи запросов движка офисного просмотра (#138, #2012). */
export const officeKeys = {
  config: ['files', 'office-config'] as const,
  /** Метаданные и подписанная ссылка файла для отдельной страницы `/files/$fileId` (#2012). */
  view: (fileId: string) => ['files', fileId, 'view'] as const,
  session: (fileId: string, mode: 'view' | 'edit', version?: number | null, theme?: OfficeTheme) =>
    [
      'files',
      fileId,
      'office-session',
      mode,
      version ?? 'latest',
      ...(theme ? [theme] : []),
    ] as const,
  /** Список версий офисного документа (GET /files/:id/versions, #495). */
  versions: (fileId: string) => ['files', fileId, 'versions'] as const,
};

/** Проверяет, является ли ключ запроса TanStack Query офисной сессией `officeKeys.session` (#1992). */
export function isOfficeSessionQueryKey(key: readonly unknown[]): boolean {
  return key[0] === 'files' && key[2] === 'office-session';
}

const OFFICE_CONFIG_FALLBACK: OfficeConfig = {
  enabled: false,
  editEnabled: false,
  maxViewBytes: 52_428_800,
};

/**
 * Конфиг движка (GET /files/office-config). Любая ошибка = «движок
 * выключен» (старый api без эндпоинта, сеть, 5xx): реестр уходит в
 * фолбэки без ошибок UI (критерий приёмки #138 «деградация без ошибок»).
 */
export function useOfficeConfig(): UseQueryResult<OfficeConfig> {
  return useQuery({
    queryKey: officeKeys.config,
    queryFn: async () => {
      try {
        return await api<OfficeConfig>('/files/office-config');
      } catch {
        return OFFICE_CONFIG_FALLBACK;
      }
    },
    staleTime: 5 * 60_000,
  });
}

/** Сессия документа (GET /files/:id/office-session?mode=…). staleTime 0 —
 * документ-ключ сессии обязан строиться от АКТУАЛЬНОЙ версии сервера:
 * кэш после «тихого» сохранения при закрытии (колбэк в полёте ~1–2 с) выдал
 * бы редактору ключ прошлой версии → DS показывал «документ был изменён»
 * (репро владельца 02.10). Открытие модалки = один лёгкий GET. */
export function useOfficeSession(
  fileId: string | null,
  mode: 'view' | 'edit',
  enabled: boolean,
  version?: number | null,
  theme?: OfficeTheme,
): UseQueryResult<OfficeSession> {
  const versionParam = version !== undefined && version !== null ? `&version=${version}` : '';
  const themeParam = theme ? `&theme=${theme}` : '';
  return useQuery({
    queryKey: officeKeys.session(fileId ?? '', mode, version, theme),
    queryFn: () =>
      api<OfficeSession>(
        `/files/${encodeURIComponent(fileId!)}/office-session?mode=${mode}${versionParam}${themeParam}`,
      ),
    enabled: enabled && fileId !== null,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** Список сохранённых версий офисного документа (`GET /files/:id/versions`, #495):
 *  staleTime 0 — обновляется по WS `task.attachment_updated` и при открытии вкладки. */
export function useOfficeVersions(
  fileId: string | null,
  enabled: boolean,
): UseQueryResult<OfficeVersionList> {
  return useQuery({
    queryKey: officeKeys.versions(fileId ?? ''),
    queryFn: () => api<OfficeVersionList>(`/files/${encodeURIComponent(fileId!)}/versions`),
    enabled: enabled && fileId !== null,
    staleTime: 0,
  });
}

/**
 * Авторизованные метаданные и подписанная ссылка файла для отдельной вкладки
 * `/files/$fileId` (`GET /api/v1/files/:id/view`, #2012):
 * `staleTime: 60_000` (в пределах 5-минутного бакета подписи, TTL ссылки 30 мин) и
 * выключенные фоновые рефетчи (`refetchOnWindowFocus`/`refetchOnReconnect: false`)
 * защищают `PdfViewer`/`TextViewer` от сброса позиции при фокусе или реконнекте,
 * а смена `accessKey` и выход из `edit` явно инвалидируют `['files', fileId]`.
 */
export function useFileView(fileId: string | null): UseQueryResult<FileViewResponse> {
  return useQuery({
    queryKey: officeKeys.view(fileId ?? ''),
    queryFn: ({ signal }) =>
      api<FileViewResponse>(`/files/${encodeURIComponent(fileId!)}/view`, { signal }),
    enabled: Boolean(fileId),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
