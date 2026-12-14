import { ui, type StorageOwnerRef, type StorageSource } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';

import { plural } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';

const strings = ui.portalSettings.storage;
const MAX_VISIBLE_AVATARS = 4;
const MAX_VISIBLE_SOURCES = 2;

/**
 * Отображение владельцев физического файла в таблицах «Хранилища» (#1504):
 * - если файл прикреплял 1 сотрудник — аватар, имя/фамилия и (опционально) подразделение;
 * - если 2 и более — равноправная склейка аватарок (до 4 шт. + счётчик `+N`) без выделения «главного»,
 *   со списком всех фамилий во всплывающей подсказке.
 */
export function StorageOwnersCell({
  owners,
  showDepartment = false,
}: {
  owners: StorageOwnerRef[];
  showDepartment?: boolean;
}) {
  if (owners.length <= 1) {
    const owner = owners[0];
    if (!owner) return null;
    return (
      <div className="flex min-w-0 items-center gap-2">
        <PersonAvatar
          name={owner.displayName}
          avatarUrl={owner.avatarUrl}
          className="size-6 shrink-0"
          decorative
        />
        <div className="min-w-0">
          <div className="truncate text-body-xs text-foreground" title={owner.displayName}>
            {owner.displayName}
          </div>
          {showDepartment && owner.departmentName ? (
            <div className="truncate text-label-xs text-muted-foreground">
              {owner.departmentName}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  const visible = owners.slice(0, MAX_VISIBLE_AVATARS);
  const rest = owners.length - visible.length;
  const fullNames = owners.map((o) => o.displayName).join(', ');

  return (
    <div className="flex min-w-0 items-center gap-2" title={fullNames}>
      <div className="flex shrink-0 items-center -space-x-2">
        {visible.map((owner) => (
          <PersonAvatar
            key={owner.id}
            name={owner.displayName}
            avatarUrl={owner.avatarUrl}
            className="size-6 shrink-0 ring-2 ring-card"
            decorative
          />
        ))}
        {rest > 0 ? (
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-label-xs font-medium text-muted-foreground ring-2 ring-card tabular-nums">
            +{rest}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Отображение мест использования физического файла в таблицах «Хранилища» (#1504):
 * уникальные чипы источников (до 2 шт. + `+N`) и спокойный моно-счётчик мест при `copyCount > 1`.
 */
export function StorageSourcesCell({
  sources,
  copyCount,
}: {
  sources: StorageSource[];
  copyCount: number;
}) {
  const visible = sources.slice(0, MAX_VISIBLE_SOURCES);
  const rest = sources.length - visible.length;
  const allLabels = sources.map((s) => strings.sources[s]).join(', ');

  return (
    <div className="flex min-w-0 items-center gap-1.5" title={allLabels}>
      <div className="flex min-w-0 items-center gap-1">
        {visible.map((src) => (
          <NodeChip key={src} className="shrink-0">
            {strings.sources[src]}
          </NodeChip>
        ))}
        {rest > 0 ? (
          <span className="shrink-0 font-mono text-label-xs text-muted-foreground tabular-nums">
            +{rest}
          </span>
        ) : null}
      </div>
      {copyCount > 1 ? (
        <span className="shrink-0 whitespace-nowrap font-mono text-label-xs text-muted-foreground tabular-nums">
          · {copyCount} {plural(copyCount, strings.badges.placesWord)}
        </span>
      ) : null}
    </div>
  );
}
