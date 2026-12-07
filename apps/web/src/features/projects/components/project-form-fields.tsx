import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import type { CounterpartyRef, CustomFieldRef, ProjectVisibility } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import { useProjectGroups } from '../../../shared/api/projects-list.js';
import { useActiveUsersList } from '../../../shared/api/users-list.js';
import { AbsenceBadge } from '../../../shared/absences/absence-badge.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { MobilePeopleAvatarStack } from '../../../shared/ui/mobile-people-choice.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { PeoplePicker } from '../../../shared/ui/people-picker.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../../shared/ui/segmented-control.js';
import { useCreateProjectGroup } from '../api/project-catalog-mutations.js';

export { ProjectDeadlineField } from './project-deadline-field.js';

const triggerClass =
  'flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 text-sm transition-colors hover:bg-accent/40 dark:bg-transparent';

/** Один сотрудник (руководитель проекта): поповер со справочником. */
export function ManagerField({
  value,
  onChange,
  label,
  disabled,
}: {
  value: string;
  onChange: (userId: string) => void;
  label: string;
  disabled?: boolean;
}) {
  const { data: users } = useActiveUsersList();
  const user = users?.items.find((entry) => entry.id === value);
  return (
    <PeoplePicker selectedIds={value ? [value] : []} ariaLabel={label} onToggle={onChange}>
      <button type="button" className={triggerClass} disabled={disabled} aria-label={label}>
        {user ? (
          <>
            <PersonAvatar
              name={user.displayName}
              avatarUrl={user.avatarUrl}
              className="size-5 shrink-0"
            />
            <span className="truncate">{user.displayName}</span>
            <AbsenceBadge userId={user.id} />
          </>
        ) : (
          <span className="truncate text-muted-foreground">{ui.common.notSet}</span>
        )}
      </button>
    </PeoplePicker>
  );
}

/** Несколько людей в поле (помощники, наблюдатели): поле — САМ триггер
 *  выбора (клик по любой точке поля открывает поповер с поиском и списком
 *  снизу — модель Битрикс24), выбранные — чипами с крестиком. Кнопки «+»
 *  справа нет: она сужала поле «лесенкой» (вердикт владельца 07.11.2026). */
export function PeopleMultiField({
  value,
  onChange,
  excludeIds = [],
  label,
  disabled,
}: {
  value: readonly string[];
  onChange: (ids: string[]) => void;
  excludeIds?: readonly string[];
  label: string;
  disabled?: boolean;
}) {
  const isMobile = useIsMobile();
  const { data: users } = useActiveUsersList();
  const byId = new Map((users?.items ?? []).map((user) => [user.id, user]));
  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((entry) => entry !== id) : [...value, id]);
  const selectedPeople = value.map((id) => ({
    id,
    displayName: byId.get(id)?.displayName ?? id,
    avatarUrl: byId.get(id)?.avatarUrl ?? null,
  }));

  return (
    <PeoplePicker
      selectedIds={value}
      excludeIds={excludeIds}
      multiple
      ariaLabel={label}
      onToggle={(id) => toggle(id)}
    >
      {isMobile ? (
        <MobilePeopleAvatarStack
          people={selectedPeople}
          placeholder={ui.common.notSet}
          ariaLabel={label}
          disabled={disabled}
        />
      ) : (
        <div
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-label={label}
          aria-disabled={disabled || undefined}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            event.currentTarget.click();
          }}
          className={cn(
            'flex min-h-8 w-full min-w-0 cursor-pointer flex-wrap items-center gap-1.5 rounded-lg border border-input px-2 py-1 text-sm transition-colors hover:bg-accent/40 dark:bg-transparent',
            disabled && 'pointer-events-none opacity-60',
          )}
        >
          {value.length === 0 ? (
            <span className="text-xs text-muted-foreground">{ui.common.notSet}</span>
          ) : (
            value.map((id) => (
              <span
                key={id}
                className="flex items-center gap-1 rounded-md bg-accent py-0.5 pr-1 pl-0.5 text-xs"
              >
                <PersonAvatar
                  name={byId.get(id)?.displayName ?? ''}
                  avatarUrl={byId.get(id)?.avatarUrl ?? null}
                  className="size-4"
                />
                <span className="max-w-32 truncate">{byId.get(id)?.displayName ?? id}</span>
                <AbsenceBadge userId={id} className="size-3" />
                <button
                  type="button"
                  disabled={disabled}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggle(id);
                  }}
                  aria-label={`${ui.common.remove}: ${byId.get(id)?.displayName ?? ''}`}
                  className="rounded-sm text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" strokeWidth={2} />
                </button>
              </span>
            ))
          )}
        </div>
      )}
    </PeoplePicker>
  );
}

/** Портфель: выбор из плоского списка + создание нового на месте. */
export function PortfolioField({
  value,
  onChange,
  label,
  disabled,
}: {
  value: string | null;
  onChange: (portfolioId: string | null) => void;
  label: string;
  disabled?: boolean;
}) {
  const { data: groups } = useProjectGroups();
  const create = useCreateProjectGroup();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const live = groups ?? [];

  function submit() {
    const trimmed = name.trim();
    if (!trimmed || create.isPending) return;
    create.mutate(trimmed, {
      onSuccess: (group) => {
        onChange(group.id);
        setName('');
        setCreating(false);
      },
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <Select
          value={value ?? 'none'}
          onValueChange={(next) => onChange(next === 'none' ? null : next)}
          disabled={disabled}
        >
          <SelectTrigger className="h-8 min-w-0 flex-1" aria-label={label}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            <SelectItem value="none">{ui.common.notSet}</SelectItem>
            {live.map((group) => (
              <SelectItem key={group.id} value={group.id}>
                {group.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          onClick={() => setCreating((prev) => !prev)}
          aria-label={ui.projects.portfolioCreate}
          title={ui.projects.portfolioCreate}
        >
          <Plus className="size-3.5" strokeWidth={1.75} />
        </Button>
      </div>
      {creating ? (
        <div className="flex min-w-0 items-center gap-1.5">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            }}
            placeholder={ui.projects.portfolioNamePlaceholder}
            aria-label={ui.projects.portfolioCreate}
            className="h-8 min-w-0 flex-1 text-sm"
          />
          <Button
            type="button"
            size="sm"
            onClick={submit}
            disabled={!name.trim() || create.isPending}
          >
            {ui.common.create}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Видимость: открытый/секретный; закрыть в секретный может только
 *  руководитель (помощнику опция недоступна — сервер отклонит, I8). */
export function VisibilityField({
  value,
  onChange,
  canMakeSecret,
  label,
  disabled,
}: {
  value: ProjectVisibility;
  onChange: (visibility: ProjectVisibility) => void;
  canMakeSecret: boolean;
  label: string;
  disabled?: boolean;
}) {
  return (
    <SegmentedControl
      ariaLabel={label}
      value={value}
      options={[
        { value: 'open', label: ui.projects.visibility.open },
        { value: 'secret', label: ui.projects.visibility.secret },
      ]}
      onChange={(next) => {
        if (next === 'secret' && !canMakeSecret) return;
        onChange(next);
      }}
      disabled={disabled}
      activeClassName={SEGMENTED_ACTIVE_TONAL}
      className={cn('max-w-64', disabled && 'opacity-60')}
    />
  );
}

/** Слияние ссылок значений (выбор в редакторе атрибута): без дублей по
 * «kind:id» — иконки и имена в окне живут до ответа сервера (Р6). */
export function mergeFieldRefs(
  prev: readonly CustomFieldRef[],
  picked: readonly CustomFieldRef[],
): CustomFieldRef[] {
  const map = new Map(prev.map((ref) => [`${ref.kind}:${ref.id}`, ref]));
  for (const ref of picked) map.set(`${ref.kind}:${ref.id}`, ref);
  return [...map.values()];
}

/** Ссылка заказчика из выбора редактора атрибута — витринное поле строки
 * журнала при оптимистичной вставке/патче (в тело мутации не идёт). */
export function counterpartyRefOf(ref: CustomFieldRef | undefined): CounterpartyRef | null {
  return ref ? { id: ref.id, name: ref.name ?? '' } : null;
}
