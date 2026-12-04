import { parseRegistryAccess } from './registry-access.service.js';

/**
 * Безопасная WS-маршрутизация события строки реестра (CTR-05):
 * открытый реестр без привязки к проекту/папке/задаче/письму уходит широковещательно
 * (gateway сужает payload до `{ registryId }`), иначе — адресно актору.
 */
export function registryRowEventRouting(
  accessRaw: unknown,
  row: {
    projectId: string | null;
    nodeId: string | null;
    taskId: string | null;
    letterId: string | null;
  },
  actorId: string,
): { realtimeBroadcast?: true; audience?: string[] } {
  const isOpen = parseRegistryAccess(accessRaw).view.mode === 'all';
  if (isOpen && !row.projectId && !row.nodeId && !row.taskId && !row.letterId) {
    return { realtimeBroadcast: true };
  }
  return { audience: [actorId] };
}
