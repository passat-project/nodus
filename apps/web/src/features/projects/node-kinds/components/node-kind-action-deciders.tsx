import { ui, type FolderActionDecider, type ProjectRole } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Plus, Trash2 } from 'lucide-react';

/** Секция настройки «Кто может запускать действие папки» (`deciders`, #865). */
export function NodeKindActionDecidersSection({
  deciders,
  canSetup,
  roles,
  onChange,
}: {
  deciders: readonly FolderActionDecider[];
  canSetup: boolean;
  roles: readonly { id: string; name: string }[];
  onChange: (next: FolderActionDecider[]) => void;
}) {
  const s = ui.nodeKinds.actions;

  function addDecider(kind: 'project_role' | 'project_viewers' | 'portal_role') {
    const next: FolderActionDecider =
      kind === 'project_viewers'
        ? { kind: 'project_viewers' }
        : kind === 'portal_role'
          ? { kind: 'portal_role', roleId: roles[0]?.id ?? '' }
          : { kind: 'project_role', role: 'manager' };
    onChange([...deciders, next]);
  }

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{s.fieldDeciders}</span>
        {canSetup ? (
          <div className="flex flex-wrap items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => addDecider('project_role')}
            >
              <Plus className="size-3" />
              {s.deciderProjectRole}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => addDecider('project_viewers')}
            >
              <Plus className="size-3" />
              {s.deciderProjectViewers}
            </Button>
            {roles.length > 0 ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => addDecider('portal_role')}
              >
                <Plus className="size-3" />
                {s.deciderPortalRole}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {deciders.length === 0 ? (
        <p className="text-xs text-muted-foreground">{s.decidersEmptyHint}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {deciders.map((decider, idx) => (
            <div
              key={idx}
              className="flex items-center gap-1.5 rounded-lg border border-border bg-background p-2"
            >
              {decider.kind === 'project_role' ? (
                <Select
                  value={decider.role}
                  disabled={!canSetup}
                  onValueChange={(role) => {
                    const next = [...deciders];
                    next[idx] = { kind: 'project_role', role: role as ProjectRole };
                    onChange(next);
                  }}
                >
                  <SelectTrigger className="h-7 flex-1 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="manager">{s.roleManager}</SelectItem>
                    <SelectItem value="assistant">{s.roleAssistant}</SelectItem>
                    <SelectItem value="participant">{s.roleParticipant}</SelectItem>
                    <SelectItem value="observer">{s.roleObserver}</SelectItem>
                  </SelectContent>
                </Select>
              ) : decider.kind === 'portal_role' ? (
                <Select
                  value={decider.roleId}
                  disabled={!canSetup}
                  onValueChange={(roleId) => {
                    const next = [...deciders];
                    next[idx] = { kind: 'portal_role', roleId };
                    onChange(next);
                  }}
                >
                  <SelectTrigger className="h-7 flex-1 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {roles.map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <span className="flex-1 text-xs text-foreground">
                  {decider.kind === 'project_viewers' ? s.deciderProjectViewers : decider.kind}
                </span>
              )}
              {canSetup ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => onChange(deciders.filter((_, i) => i !== idx))}
                >
                  <Trash2 className="size-3.5 text-muted-foreground" />
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
