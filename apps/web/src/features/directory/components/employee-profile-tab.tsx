import { useRef } from 'react';
import { Camera } from 'lucide-react';
import { toast } from 'sonner';
import type { PresenceStatus, UserCard, UserListItem } from '@nodus/contracts';
import { SystemRole, ui } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { cn } from '@nodus/ui/lib/utils';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { avatarIssueMessage, validateAvatarFile } from '../../../shared/chat/avatar-upload.js';
import { CustomFieldsBlock } from '../../../shared/custom-fields/custom-fields-block.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { EntityFields } from '../../../shared/ui/entity-fields.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { useRemoveMyAvatar, useSetMyAvatar } from '../api/directory-api.js';
import { employeeProfileDefs } from '../lib/employee-profile-fields.js';
import { ProfileSectionHeading } from './profile-section-heading.js';

const VISIBILITY_KEY = 'nodus-employee-fields-v1';

const presenceTone: Record<PresenceStatus, 'success' | 'warning' | 'muted'> = {
  online: 'success',
  away: 'warning',
  offline: 'muted',
};

function presenceLabel(status: PresenceStatus): string {
  if (status === 'online') return ui.common.online;
  if (status === 'away') return ui.common.away;
  return ui.common.offline;
}

/**
 * Постоянная ЛЕВАЯ зона профиля карточки сотрудника (#750, #923): БОЛЬШАЯ
 * фотография у ЛЕВОГО края (камера — только своя карточка; в колонкой
 * раскладке не центрируется) с presence-чипом под ней и подписью
 * «Администратор» под чипом (если роль выдана), заголовок
 * «Информация о сотруднике» над полями-реестром полного UserCard (до 46rem
 * зоны поля идут под фото, дальше — справа; 1↔2 колонки — по ширине колонки
 * полей плюс стадия двух колонок по ширине зоны), ниже — «Подчинённые» тем же
 * стилем заголовка и сеткой 1↔2 по ширине зоны (замы — первыми, «заместитель»
 * справа от имени), переход в карточки стеком (ADR-0009). Кнопки правки и
 * действий живут в нижней полосе зоны (`EmployeeProfileBar`), не здесь; скролл
 * своей зоны, по горизонтали контент не скроллится.
 */
export function EmployeeProfileTab({
  card,
  listItem,
  manager,
  subordinates,
  deputyIds,
  presenceStatus,
  canEditAvatar = false,
}: {
  card: UserCard;
  listItem: UserListItem;
  manager: UserListItem | undefined;
  subordinates: UserListItem[];
  /** Кто из подчинённых — зам подразделения главы (#923): строка помечается
   *  «заместитель», чтобы глава другого отдела не выглядел рядовым сотрудником. */
  deputyIds?: ReadonlySet<string>;
  presenceStatus: PresenceStatus;
  /** Своя карточка (#186): фото кликабельно — загрузка/смена/удаление. */
  canEditAvatar?: boolean;
}) {
  const isMobile = useIsMobile();
  const openCard = useOpenCard();
  const setAvatar = useSetMyAvatar();
  const removeAvatar = useRemoveMyAvatar();
  const avatarInputRef = useRef<HTMLInputElement>(null);
  // «Администратор» — подписью под presence-чипом под фото (вердикт приёмки
  // 18.11.2026), в том числе на своей карточке.
  const isAdmin = card.roles.some((role) => role.code === SystemRole.ADMIN);

  function onAvatarPicked(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const issue = validateAvatarFile(file);
    if (issue) {
      toast.error(avatarIssueMessage(issue));
      return;
    }
    setAvatar.mutate(file);
  }

  const photo = (
    <PersonAvatar
      name={card.displayName}
      avatarUrl={card.avatarUrl}
      className={isMobile ? 'size-24' : 'size-28 md:size-44'}
      fallbackClass={isMobile ? 'text-2xl' : 'text-2xl md:text-4xl'}
    />
  );

  return (
    <div
      className={cn(
        'h-full overflow-x-hidden overflow-y-auto',
        isMobile ? 'px-5 py-6' : 'p-4 md:p-6',
      )}
    >
      <div className="mx-auto w-full max-w-6xl">
        <div
          className={cn(
            'flex flex-col gap-y-6',
            !isMobile &&
              'gap-y-7 @min-[46rem]/zone:flex-row @min-[46rem]/zone:items-start @min-[46rem]/zone:gap-x-8 @min-[46rem]/zone:gap-y-0',
          )}
        >
          {/* Фото профиля: на десктопе — у левого края (`self-start`), на мобильном —
              центрированный hero-блок с ФИО, должностью и индикатором присутствия (#1283). */}
          <div
            className={cn(
              'flex shrink-0 flex-col items-center gap-2.5',
              isMobile ? 'w-full self-center text-center' : 'self-start',
            )}
          >
            {canEditAvatar ? (
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <button
                    type="button"
                    onClick={() => avatarInputRef.current?.click()}
                    aria-label={card.avatarUrl ? ui.common.avatarChange : ui.common.avatarUpload}
                    title={card.avatarUrl ? ui.common.avatarChange : ui.common.avatarUpload}
                    className={cn(
                      'group relative rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-port',
                      isMobile ? 'size-24' : 'size-28 md:size-44',
                    )}
                  >
                    {photo}
                    {isMobile ? (
                      <span
                        aria-hidden
                        className="absolute right-0 bottom-0 flex size-8 items-center justify-center rounded-full border-2 border-card bg-primary text-primary-foreground shadow-xs"
                      >
                        <Camera className="size-4" strokeWidth={1.75} />
                      </span>
                    ) : (
                      <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                        <Camera className="size-7" strokeWidth={1.75} aria-hidden />
                      </span>
                    )}
                  </button>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem onClick={() => avatarInputRef.current?.click()}>
                    {card.avatarUrl ? ui.common.avatarChange : ui.common.avatarUpload}
                  </ContextMenuItem>
                  {card.avatarUrl ? (
                    <ContextMenuItem variant="destructive" onClick={() => removeAvatar.mutate()}>
                      {ui.common.avatarRemove}
                    </ContextMenuItem>
                  ) : null}
                </ContextMenuContent>
              </ContextMenu>
            ) : (
              photo
            )}
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={onAvatarPicked}
              aria-hidden
              tabIndex={-1}
            />
            {isMobile ? (
              <div className="flex flex-col items-center gap-0.5 px-2">
                <h2 className="text-lg leading-snug font-semibold text-foreground">
                  {card.displayName}
                </h2>
                {listItem.positionName ? (
                  <p className="text-sm text-muted-foreground">{listItem.positionName}</p>
                ) : null}
              </div>
            ) : null}
            <div className="flex flex-col items-center gap-1">
              {card.status === 'active' ? (
                <NodeChip tone={presenceTone[presenceStatus]}>
                  <span
                    aria-hidden
                    className={
                      presenceStatus === 'online'
                        ? 'size-1.5 rounded-full bg-presence-online'
                        : presenceStatus === 'away'
                          ? 'size-1.5 rounded-full bg-presence-away'
                          : 'size-1.5 rounded-full bg-muted-foreground'
                    }
                  />
                  {presenceLabel(presenceStatus)}
                </NodeChip>
              ) : (
                <NodeChip tone="muted">
                  {card.status === 'deactivated'
                    ? ui.employees.statusDeactivated
                    : ui.employees.statusInvited}
                </NodeChip>
              )}
              {isAdmin ? (
                <span className="text-xs text-muted-foreground">{ui.employees.adminBadge}</span>
              ) : null}
            </div>
          </div>
          <div className="@container min-w-0 w-full max-w-[56rem] @min-[46rem]/zone:flex-1 @min-[46rem]/zone:basis-[30rem]">
            <ProfileSectionHeading label={ui.employees.profileInfo} />
            <div
              className={cn(
                isMobile && 'mt-2 rounded-2xl border border-border bg-muted/20 px-4 py-1.5',
              )}
            >
              <EntityFields
                defs={employeeProfileDefs({ card, listItem, manager, openCard })}
                storageKey={VISIBILITY_KEY}
                stackBelow="22rem"
                className={cn(!isMobile && 'mt-1.5 @min-[55rem]/zone:grid-cols-2')}
              />
            </div>
          </div>
        </div>
        <div className="@container">
          <CustomFieldsBlock
            module="employee"
            values={card.customFields}
            refs={card.customFieldRefs ?? []}
            canEdit={false}
            title={ui.employees.customAttributes}
            stackBelow="22rem"
            className={isMobile ? 'mt-6' : 'mt-9'}
            heading={(count) => (
              <ProfileSectionHeading label={ui.employees.customAttributes} count={count} />
            )}
            onChange={() => undefined}
          />
        </div>
        <div className={isMobile ? 'mt-6' : 'mt-9'}>
          <ProfileSectionHeading label={ui.employees.subordinates} count={subordinates.length} />
        </div>
        <div
          data-slot="profile-subordinates"
          className={cn(
            'grid grid-cols-1 gap-x-12 gap-y-0.5 @min-[55rem]:grid-cols-2',
            isMobile ? 'mt-2 rounded-2xl border border-border bg-muted/20 px-4 py-2' : 'mt-1.5',
          )}
        >
          {subordinates.length === 0 ? (
            <p className="py-1 text-sm text-muted-foreground">{ui.common.empty}</p>
          ) : null}
          {subordinates.map((person) => {
            const isDeputy = deputyIds?.has(person.id) ?? false;
            return (
              <button
                key={person.id}
                type="button"
                data-slot="profile-subordinate"
                onClick={() => openCard({ kind: 'employee', id: person.id })}
                className="-mx-2 flex min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/50"
              >
                <PersonAvatar
                  name={person.displayName}
                  avatarUrl={person.avatarUrl}
                  className="size-7 shrink-0"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5 @min-[30rem]:flex-row @min-[30rem]:items-center @min-[30rem]:gap-2.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 truncate text-sm" title={person.displayName}>
                      {person.displayName}
                    </span>
                    {isDeputy ? (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {ui.employees.deputyBadge}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className="min-w-0 truncate text-xs text-muted-foreground @min-[30rem]:ml-auto"
                    title={person.positionName ?? undefined}
                  >
                    {person.positionName ?? ''}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
