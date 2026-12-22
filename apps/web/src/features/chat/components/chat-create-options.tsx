import { ChevronDown, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ui, type ConversationMemberRole } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Textarea } from '@nodus/ui/components/textarea';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';

type PermKey = 'addMembers' | 'removeMembers' | 'changeInfo' | 'post' | 'manageSettings';

/** Дефолты матрицы прав — зеркало серверных (контракт #91, модель Bitrix24). */
export const DEFAULT_PERMISSIONS: Record<PermKey, ConversationMemberRole> = {
  addMembers: 'member',
  removeMembers: 'admin',
  changeInfo: 'admin',
  post: 'member',
  manageSettings: 'owner',
};

const PERM_LABELS: Record<PermKey, string> = {
  addMembers: ui.chat.permAddMembers,
  removeMembers: ui.chat.permRemoveMembers,
  changeInfo: ui.chat.permChangeInfo,
  post: ui.chat.permPost,
  manageSettings: ui.chat.permManageSettings,
};

function RoleSelect({
  permKey,
  value,
  onChange,
}: {
  permKey: PermKey;
  value: ConversationMemberRole;
  onChange: (role: ConversationMemberRole) => void;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{PERM_LABELS[permKey]}</span>
      <Select value={value} onValueChange={(role) => onChange(role as ConversationMemberRole)}>
        {/* Подпись сверху, список под ней — на всю ширину окна, без пустоты справа;
            на десктопе прежние компактные 224px (#1283). */}
        <SelectTrigger className="w-full sm:w-56">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="end" sideOffset={4}>
          {permKey !== 'manageSettings' ? (
            <>
              <SelectItem value="member">{ui.chat.roleMember}</SelectItem>
              <SelectItem value="admin">{ui.chat.roleAdmin}</SelectItem>
            </>
          ) : null}
          <SelectItem value="owner">{ui.chat.roleOwner}</SelectItem>
        </SelectContent>
      </Select>
    </label>
  );
}

/** Сворачиваемая секция окна создания (модель аккордеонов Bitrix24). */
function CreateSection({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="rounded-lg border border-border">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
      >
        <NodeLabel label={title} />
        <ChevronDown
          className={cn(
            'ml-auto size-4 text-muted-foreground transition-transform',
            open && 'rotate-180',
          )}
          strokeWidth={1.75}
        />
      </button>
      {open ? <div className="flex flex-col gap-4 px-3 pt-1 pb-4">{children}</div> : null}
    </section>
  );
}

function TypeRadio({
  checked,
  title,
  hint,
  onSelect,
}: {
  checked: boolean;
  title: string;
  hint: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className="flex items-start gap-2.5 text-left"
    >
      <span
        className={cn(
          'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
          checked ? 'border-info' : 'border-input',
        )}
      >
        {checked ? <span className="size-2 rounded-full bg-info" /> : null}
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}

export function ChatCreateOptions({
  kind,
  visibility,
  setVisibility,
  description,
  setDescription,
  permissions,
  setPermissions,
}: {
  kind: 'group' | 'project_channel';
  visibility: 'closed' | 'open';
  setVisibility: (v: 'closed' | 'open') => void;
  description: string;
  setDescription: (v: string) => void;
  permissions: typeof DEFAULT_PERMISSIONS;
  setPermissions: (v: typeof DEFAULT_PERMISSIONS) => void;
}) {
  const isMobile = useIsMobile();
  return (
    <>
      <CreateSection title={ui.chat.chatSettingsSection}>
        {kind === 'group' ? (
          <div role="radiogroup" aria-label={ui.chat.chatTypeLabel} className="flex flex-col gap-3">
            <TypeRadio
              checked={visibility === 'closed'}
              title={ui.chat.chatTypeClosed}
              hint={ui.chat.chatTypeClosedHint}
              onSelect={() => setVisibility('closed')}
            />
            <TypeRadio
              checked={visibility === 'open'}
              title={ui.chat.chatTypeOpen}
              hint={ui.chat.chatTypeOpenHint}
              onSelect={() => setVisibility('open')}
            />
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">{ui.chat.channelOpenHint}</span>
        )}
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            {ui.chat.descriptionLabel}
          </span>
          <Textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={ui.chat.descriptionPlaceholder}
            rows={3}
            className="resize-none text-sm"
          />
        </label>
      </CreateSection>

      <CreateSection title={ui.chat.permissionsSection}>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            {ui.chat.moderatorsLabel}
          </span>
          {/* Телефон (#1283): полноценная кнопка под палец вместо тонкой текстовой ссылки. */}
          {isMobile ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-12 w-full justify-start gap-2"
              onClick={() => toast(ui.chat.actionSoon)}
            >
              <Plus aria-hidden />
              {ui.chat.addModerator}
            </Button>
          ) : (
            <button
              type="button"
              onClick={() => toast(ui.chat.actionSoon)}
              className="w-fit px-1.5 py-1 text-xs font-medium text-info hover:underline"
            >
              + {ui.chat.addModerator}
            </button>
          )}
        </div>
        {(Object.keys(DEFAULT_PERMISSIONS) as PermKey[]).map((key) => (
          <RoleSelect
            key={key}
            permKey={key}
            value={permissions[key]}
            onChange={(role) => setPermissions({ ...permissions, [key]: role })}
          />
        ))}
      </CreateSection>
    </>
  );
}
