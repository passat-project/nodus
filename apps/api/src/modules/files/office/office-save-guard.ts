import type { AuditRepository } from '../../../core/audit/audit.repository.js';
import type { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { OfficeSessionsStore } from './office-sessions.store.js';

/** Итог проверки состава редакторов документа для колбэка сохранения. */
export type OfficeEditorCheck =
  | { kind: 'unavailable'; error: unknown }
  | { kind: 'ok'; editors: string[]; allDeactivated: boolean };

/**
 * Вторая линия после drop (#356): все ли зарегистрированные редакторы
 * документа уволены. Источник — реестр сессий, а не `body.users` (для
 * status 2/6 это только последний редактор). Реестр недоступен — `unavailable`
 * (вызывающий решает fail-open); пустой реестр — не блокируем (старые сессии).
 */
export async function registeredEditorsCheck(
  sessions: OfficeSessionsStore,
  profiles: UserProfileReader,
  documentKey: string,
): Promise<OfficeEditorCheck> {
  let editors: string[];
  try {
    editors = await sessions.editorsOf(documentKey);
  } catch (error) {
    return { kind: 'unavailable', error };
  }
  if (editors.length === 0) return { kind: 'ok', editors, allDeactivated: false };
  const active = await profiles.filterActiveUserIds(editors);
  return { kind: 'ok', editors, allDeactivated: active.length === 0 };
}

/**
 * Проверяет через доменные контрибьюторы прав файлов (`FileAccessRegistry`),
 * заморожен ли файл в своём контексте (`immutable === true`, #464).
 */
export async function isFileImmutable(
  fileAccess: FileAccessRegistry | undefined,
  fileId: string,
  actorId: string,
): Promise<boolean> {
  for (const contributor of fileAccess?.contributors() ?? []) {
    const decision = await contributor.check(fileId, actorId);
    if (decision?.immutable) return true;
  }
  return false;
}

/** Записывает в журнал аудита отказ сохранения версии ONLYOFFICE. */
export async function recordOfficeSaveRejected(
  audit: AuditRepository,
  fileId: string,
  details: Record<string, unknown>,
): Promise<void> {
  await audit.append({
    actorId: null,
    action: 'files.office_save_rejected',
    entityType: 'file',
    entityId: fileId,
    details,
  });
}
