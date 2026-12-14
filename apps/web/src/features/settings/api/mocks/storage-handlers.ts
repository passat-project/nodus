import { HttpResponse, http } from 'msw';
import {
  ErrorCode,
  Permission,
  storageFileIdsBodySchema,
  storageNotifyUserBodySchema,
  type StorageS3ScanResult,
} from '@nodus/contracts';

import { useAuthStore } from '../../../../shared/auth-store.js';
import { MOCK_FILE_SHARED_GROUPS, syncMockSharedCounts } from './storage-mock-data.js';
import {
  buildMockOverview,
  buildMockUsers,
  resetStorageMockState,
  S3_ORPHAN_BYTES,
  storageMockWorld,
} from './storage-mock-state.js';

export { resetStorageMockState };

function canManage(): boolean {
  return (useAuthStore.getState().user?.permissions ?? []).includes(
    Permission.PORTAL_SETTINGS_MANAGE,
  );
}

function forbidden() {
  return HttpResponse.json({ code: ErrorCode.FORBIDDEN, message: 'Forbidden' }, { status: 403 });
}

function badRequest(message: string) {
  return HttpResponse.json({ code: ErrorCode.VALIDATION_FAILED, message }, { status: 400 });
}

/** MSW-хэндлеры вкладки «Настройки портала → Хранилище» (#1238). */
export const storageHandlers = [
  http.get('/api/v1/admin/storage/overview', () =>
    canManage() ? HttpResponse.json(buildMockOverview()) : forbidden(),
  ),

  http.get('/api/v1/admin/storage/users', ({ request }) => {
    if (!canManage()) return forbidden();
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const sort = url.searchParams.get('sort') ?? 'totalBytes:desc';
    const directOnly = url.searchParams.get('directOnly') === 'true';

    let rows = buildMockUsers();
    if (directOnly) rows = rows.filter((r) => r.directBytes > 0);
    if (q) {
      rows = rows.filter(
        (r) =>
          r.displayName.toLowerCase().includes(q) ||
          (r.departmentName ?? '').toLowerCase().includes(q),
      );
    }
    const [field, dir] = sort.split(':') as [string, 'asc' | 'desc'];
    const sign = dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const av = (a as Record<string, unknown>)[field];
      const bv = (b as Record<string, unknown>)[field];
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sign;
      return String(av ?? '').localeCompare(String(bv ?? '')) * sign;
    });
    return HttpResponse.json({ items: rows, nextCursor: null, totalCount: rows.length });
  }),

  http.get('/api/v1/admin/storage/files', ({ request }) => {
    if (!canManage()) return forbidden();
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const ownerId = url.searchParams.get('ownerId');
    const source = url.searchParams.get('source');
    const category = url.searchParams.get('category');
    const minBytes = Number(url.searchParams.get('minBytes') ?? 0);
    const olderDays = Number(url.searchParams.get('olderDays') ?? 0);
    const duplicatesOnly = url.searchParams.get('duplicatesOnly') === 'true';
    const sort = url.searchParams.get('sort') ?? 'totalBytes:desc';

    let rows = syncMockSharedCounts(storageMockWorld.files);
    if (ownerId) rows = rows.filter((f) => f.owner.id === ownerId);
    if (source) rows = rows.filter((f) => f.source === source);
    if (category) rows = rows.filter((f) => f.category === category);
    if (minBytes > 0) rows = rows.filter((f) => f.totalBytes >= minBytes);
    if (olderDays > 0) {
      const cutoff = Date.now() - olderDays * 86_400_000;
      rows = rows.filter((f) => new Date(f.createdAt).getTime() <= cutoff);
    }
    if (duplicatesOnly)
      rows = rows.filter((f) => f.sharedCopiesCount > 1 || f.isDuplicateCandidate);
    if (q) {
      rows = rows.filter(
        (f) =>
          f.name.toLowerCase().includes(q) ||
          f.owner.displayName.toLowerCase().includes(q) ||
          (f.contextLabel ?? '').toLowerCase().includes(q),
      );
    }
    const [field, dir] = sort.split(':') as [string, 'asc' | 'desc'];
    const sign = dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      if (field === 'name') return a.name.localeCompare(b.name, 'ru') * sign;
      if (field === 'createdAt') return a.createdAt.localeCompare(b.createdAt) * sign;
      return (a.totalBytes - b.totalBytes) * sign;
    });
    const totalBytes = rows.reduce((s, f) => s + f.totalBytes, 0);
    return HttpResponse.json({
      items: rows,
      nextCursor: null,
      totalCount: rows.length,
      totalBytes,
    });
  }),

  http.post('/api/v1/admin/storage/files/trash', async ({ request }) => {
    if (!canManage()) return forbidden();
    const parsed = storageFileIdsBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest('Invalid ids');
    const idSet = new Set(parsed.data.ids);
    const targets = storageMockWorld.files.filter((f) => idSet.has(f.id));
    const protectedIds = targets.filter((f) => f.locked).map((f) => f.id);
    if (protectedIds.length > 0) {
      return HttpResponse.json(
        {
          code: ErrorCode.STORAGE_FILE_PROTECTED,
          message: 'Official letter files are protected',
          details: { protectedIds },
        },
        { status: 409 },
      );
    }
    const now = new Date();
    const expires = new Date(now.getTime() + 30 * 86_400_000);
    let freedBytes = 0;
    for (const f of targets) {
      freedBytes += f.totalBytes;
      storageMockWorld.trash.unshift({
        id: f.id,
        name: f.name,
        extension: f.extension,
        mime: f.mime,
        category: f.category,
        size: f.size,
        totalBytes: f.totalBytes,
        source: f.source,
        contextLabel: f.contextLabel,
        owner: f.owner,
        deletedAt: now.toISOString(),
        deletedByName: useAuthStore.getState().user?.displayName ?? 'Администратор',
        deletedReason: 'admin_cleanup',
        expiresAt: expires.toISOString(),
        daysLeft: 30,
      });
    }
    storageMockWorld.files = syncMockSharedCounts(
      storageMockWorld.files.filter((f) => !idSet.has(f.id)),
    );
    return HttpResponse.json({ affectedCount: targets.length, freedBytes });
  }),

  http.get('/api/v1/admin/storage/trash', ({ request }) => {
    if (!canManage()) return forbidden();
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const reason = url.searchParams.get('reason');
    let rows = [...storageMockWorld.trash];
    if (reason) rows = rows.filter((t) => t.deletedReason === reason);
    if (q) {
      rows = rows.filter(
        (t) => t.name.toLowerCase().includes(q) || t.owner.displayName.toLowerCase().includes(q),
      );
    }
    const totalBytes = rows.reduce((s, t) => s + t.totalBytes, 0);
    return HttpResponse.json({
      items: rows,
      nextCursor: null,
      totalCount: rows.length,
      totalBytes,
    });
  }),

  http.post('/api/v1/admin/storage/trash/restore', async ({ request }) => {
    if (!canManage()) return forbidden();
    const parsed = storageFileIdsBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest('Invalid ids');
    const idSet = new Set(parsed.data.ids);
    const targets = storageMockWorld.trash.filter((t) => idSet.has(t.id));
    let freedBytes = 0;
    for (const t of targets) {
      freedBytes += t.totalBytes;
      storageMockWorld.files.unshift({
        id: t.id,
        name: t.name,
        extension: t.extension,
        mime: t.mime,
        category: t.category,
        size: t.size,
        versionsBytes: 0,
        derivativesBytes: Math.max(0, t.totalBytes - t.size),
        totalBytes: t.totalBytes,
        versionCount: 1,
        source: t.source,
        contextLabel: t.contextLabel,
        owner: t.owner,
        createdAt: t.deletedAt,
        locked: t.source === 'letter',
        isDuplicateCandidate: false,
        sharedCopiesCount: 1,
      });
    }
    storageMockWorld.files = syncMockSharedCounts(storageMockWorld.files);
    storageMockWorld.trash = storageMockWorld.trash.filter((t) => !idSet.has(t.id));
    return HttpResponse.json({ affectedCount: targets.length, freedBytes });
  }),

  http.post('/api/v1/admin/storage/trash/purge', async ({ request }) => {
    if (!canManage()) return forbidden();
    const parsed = storageFileIdsBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest('Invalid ids');
    const idSet = new Set(parsed.data.ids);
    const targets = storageMockWorld.trash.filter((t) => idSet.has(t.id));
    const remaining = storageMockWorld.trash.filter((t) => !idSet.has(t.id));
    const liveGroups = new Set<string>();
    for (const f of storageMockWorld.files) {
      const g = MOCK_FILE_SHARED_GROUPS.get(f.id);
      if (g) liveGroups.add(g);
    }
    for (const t of remaining) {
      const g = MOCK_FILE_SHARED_GROUPS.get(t.id);
      if (g) liveGroups.add(g);
    }
    const freedGroups = new Set<string>();
    let freedBytes = 0;
    for (const t of targets) {
      const g = MOCK_FILE_SHARED_GROUPS.get(t.id);
      if (g) {
        if (!liveGroups.has(g) && !freedGroups.has(g)) {
          freedGroups.add(g);
          freedBytes += t.totalBytes;
        }
      } else {
        freedBytes += t.totalBytes;
      }
    }
    storageMockWorld.trash = remaining;
    return HttpResponse.json({ affectedCount: targets.length, freedBytes });
  }),

  http.post('/api/v1/admin/storage/trash/empty', () => {
    if (!canManage()) return forbidden();
    const affectedCount = storageMockWorld.trash.length;
    const liveGroups = new Set<string>();
    for (const f of storageMockWorld.files) {
      const g = MOCK_FILE_SHARED_GROUPS.get(f.id);
      if (g) liveGroups.add(g);
    }
    const freedGroups = new Set<string>();
    let freedBytes = 0;
    for (const t of storageMockWorld.trash) {
      const g = MOCK_FILE_SHARED_GROUPS.get(t.id);
      if (g) {
        if (!liveGroups.has(g) && !freedGroups.has(g)) {
          freedGroups.add(g);
          freedBytes += t.totalBytes;
        }
      } else {
        freedBytes += t.totalBytes;
      }
    }
    storageMockWorld.trash = [];
    return HttpResponse.json({ affectedCount, freedBytes });
  }),

  http.get('/api/v1/admin/storage/cleanup/summary', () =>
    canManage() ? HttpResponse.json(storageMockWorld.cleanup) : forbidden(),
  ),

  http.post('/api/v1/admin/storage/cleanup/prune-versions', () => {
    if (!canManage()) return forbidden();
    const prev = storageMockWorld.cleanup.oldVersions;
    storageMockWorld.files = storageMockWorld.files.map((f) => ({
      ...f,
      versionsBytes: 0,
      versionCount: 1,
      totalBytes: f.size + f.derivativesBytes,
    }));
    storageMockWorld.cleanup = { ...storageMockWorld.cleanup, oldVersions: { count: 0, bytes: 0 } };
    return HttpResponse.json({ affectedCount: prev.count, freedBytes: prev.bytes });
  }),

  http.post('/api/v1/admin/storage/cleanup/unclaimed-and-exports', () => {
    if (!canManage()) return forbidden();
    const prev = storageMockWorld.cleanup.unclaimedAndExports;
    storageMockWorld.cleanup = {
      ...storageMockWorld.cleanup,
      unclaimedAndExports: { count: 0, bytes: 0 },
    };
    return HttpResponse.json({ affectedCount: prev.count, freedBytes: prev.bytes });
  }),

  http.post('/api/v1/admin/storage/cleanup/stale-avatars-and-previews', () => {
    if (!canManage()) return forbidden();
    const prev = storageMockWorld.cleanup.staleAvatarsAndPreviews;
    storageMockWorld.cleanup = {
      ...storageMockWorld.cleanup,
      staleAvatarsAndPreviews: { count: 0, bytes: 0 },
    };
    return HttpResponse.json({ affectedCount: prev.count, freedBytes: prev.bytes });
  }),

  http.post('/api/v1/admin/storage/cleanup/s3-scan', () => {
    if (!canManage()) return forbidden();
    const result: StorageS3ScanResult = {
      scannedAt: new Date().toISOString(),
      scannedObjects: 14_912,
      orphanCount: 9,
      orphanBytes: S3_ORPHAN_BYTES,
    };
    storageMockWorld.cleanup = { ...storageMockWorld.cleanup, s3Orphans: result };
    return HttpResponse.json(result);
  }),

  http.post('/api/v1/admin/storage/cleanup/s3-orphans', () => {
    if (!canManage()) return forbidden();
    const prev = storageMockWorld.cleanup.s3Orphans;
    if (prev) {
      storageMockWorld.cleanup = {
        ...storageMockWorld.cleanup,
        s3Orphans: { ...prev, orphanCount: 0, orphanBytes: 0 },
      };
    }
    return HttpResponse.json({
      affectedCount: prev?.orphanCount ?? 0,
      freedBytes: prev?.orphanBytes ?? 0,
    });
  }),

  http.post('/api/v1/admin/storage/reindex', () => {
    if (!canManage()) return forbidden();
    storageMockWorld.indexedAt = new Date().toISOString();
    return HttpResponse.json({
      indexedCount: storageMockWorld.files.length + storageMockWorld.trash.length,
      indexedAt: storageMockWorld.indexedAt,
    });
  }),

  http.post('/api/v1/admin/storage/notify-user', async ({ request }) => {
    if (!canManage()) return forbidden();
    const parsed = storageNotifyUserBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return badRequest('Invalid body');
    const prev = storageMockWorld.notifiedAt.get(parsed.data.userId) ?? 0;
    if (Date.now() - prev < 86_400_000) {
      return HttpResponse.json(
        { code: ErrorCode.STORAGE_NOTIFY_RATE_LIMITED, message: 'Already notified within 24h' },
        { status: 429 },
      );
    }
    storageMockWorld.notifiedAt.set(parsed.data.userId, Date.now());
    return HttpResponse.json({ sent: true });
  }),
];
