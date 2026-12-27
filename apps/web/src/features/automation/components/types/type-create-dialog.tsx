import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ui, type StageColor } from '@nodus/contracts';
import { processTypeIconSchema, type ProcessTypeIcon } from '@nodus/contracts';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { useCreateProcessType, useProcessTypes } from '../../api/automation-api.js';
import { useCanManageWorkflows } from '../../lib/use-can-manage-workflows.js';
import { stageColorOrder, stageTone } from '../../../../shared/ui/board/stage-tone.js';
import { ProcessTypeGlyph } from '../../../../shared/workflow/process-type-icon.js';
import { replaceProcessesSurface } from '../../../../shared/workflow/processes-surface-search.js';

const ICONS = processTypeIconSchema.options;

/**
 * Диалог создания типа процесса: название, значок (закрытый набор), цвет
 * (5 тонов), основа маршрута — копия типа той же категории или «Простой».
 * Созданный тип скрыт и выбран. Категория здесь — задача (письма — #55).
 */
export function ProcessTypeCreateDialog({
  onClose,
  onCreated,
  defaultBaseTypeId,
  defaultCategory,
  defaultDirection,
}: {
  onClose: () => void;
  /** Созданный тип остаётся в контексте списка (без перехода на маршрут):
   *  списочные вкладки «Процессов» увязывают его с местом создания (#857). */
  onCreated?: (id: string) => void;
  /** Основа по умолчанию («Копировать тип» из шапки или меню строки). */
  defaultBaseTypeId?: string;
  /** Предвыбранная категория при копировании типа (задача или письмо). */
  defaultCategory?: 'task' | 'letter';
  /** Предвыбранное направление при копировании типа письма (входящее/исходящее). */
  defaultDirection?: 'incoming' | 'outgoing' | null;
}) {
  const canManage = useCanManageWorkflows();
  const { data: types } = useProcessTypes();
  const create = useCreateProcessType();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [icon, setIcon] = useState<ProcessTypeIcon>('square-check');
  const [color, setColor] = useState<StageColor>('neutral');
  // Категория и направление (#463, #1920): при копировании типа берём категорию
  // и направление исходного типа до явного ручного переключения пользователем.
  const [categoryOverride, setCategoryOverride] = useState<'task' | 'letter' | null>(null);
  const [directionOverride, setDirectionOverride] = useState<'incoming' | 'outgoing' | null>(null);
  const [base, setBase] = useState<{ kind: 'copy'; typeId: string } | { kind: 'simple' }>(
    defaultBaseTypeId ? { kind: 'copy', typeId: defaultBaseTypeId } : { kind: 'simple' },
  );

  const inferredBase = useMemo(
    () => (defaultBaseTypeId ? (types ?? []).find((t) => t.id === defaultBaseTypeId) : undefined),
    [types, defaultBaseTypeId],
  );
  const category: 'task' | 'letter' =
    categoryOverride ??
    defaultCategory ??
    (inferredBase?.category === 'letter' ? 'letter' : 'task');
  const direction: 'incoming' | 'outgoing' =
    directionOverride ?? defaultDirection ?? inferredBase?.direction ?? 'incoming';

  const baseTypes = useMemo(
    () =>
      (types ?? []).filter(
        (t) =>
          !t.archivedAt &&
          (category === 'task' ? t.category === 'task' : t.direction === direction),
      ),
    [types, category, direction],
  );
  /** Основа письма: выбранная копия из текущего направления или первый тип направления. */
  const letterBaseId =
    base.kind === 'copy' && baseTypes.some((t) => t.id === base.typeId)
      ? base.typeId
      : (baseTypes[0]?.id ?? null);
  /** Выбранное значение списка основы: для задач доступен режим «Простой», для писем — копия. */
  const selectedBaseValue =
    category === 'letter'
      ? (letterBaseId ?? '')
      : base.kind === 'copy' && baseTypes.some((t) => t.id === base.typeId)
        ? base.typeId
        : 'simple';
  const trimmed = name.trim();
  const taken = baseTypes.some((t) => t.name.toLowerCase() === trimmed.toLowerCase());

  const submit = () => {
    if (!trimmed || taken) return;
    if (category === 'letter' && !letterBaseId) return;
    create.mutate(
      {
        name: trimmed,
        category,
        ...(category === 'letter' ? { direction } : {}),
        icon,
        color,
        // Письмо начинается копией маршрута своего направления: «простой»
        // маршрут письму не годится (нет регистрации, номеров и связи ответа).
        // Для задачи используем `selectedBaseValue`, чтобы отправляемая основа всегда
        // совпадала с отображаемой в селекте (#1920).
        base:
          category === 'letter'
            ? { kind: 'copy', typeId: letterBaseId ?? '' }
            : selectedBaseValue === 'simple'
              ? { kind: 'simple' }
              : { kind: 'copy', typeId: selectedBaseValue },
      },
      {
        onSuccess: (type) => {
          toast.success(ui.automation.createdHint);
          if (onCreated) onCreated(type.id);
          else {
            void navigate({
              to: '/automation',
              search: (prev) =>
                replaceProcessesSurface({ ...prev, tab: 'processes' }, { type: type.id }),
            });
          }
          onClose();
        },
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* Окно пополняется данными: мимо-клик не закрывает (правило 30.09). */}
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{ui.automation.createTitle}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-label text-muted-foreground">{ui.automation.fieldName}</span>
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={ui.automation.fieldNamePlaceholder}
              aria-invalid={taken || undefined}
              onKeyDown={(e) => e.key === 'Enter' && submit()}
            />
            {taken ? <span className="text-xs text-danger">{ui.automation.nameTaken}</span> : null}
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="text-label text-muted-foreground">{ui.automation.fieldCategory}</span>
            <div className="flex gap-2">
              {(['task', 'letter'] as const).map((kind) => (
                <Button
                  key={kind}
                  type="button"
                  size="sm"
                  variant={category === kind ? 'default' : 'outline'}
                  onClick={() => {
                    setCategoryOverride(kind);
                    setBase({ kind: 'simple' });
                  }}
                >
                  {kind === 'task' ? ui.automation.categoryTask : ui.automation.categoryLetter}
                </Button>
              ))}
            </div>
            {category === 'letter' ? (
              <div className="flex items-center gap-2">
                {(['incoming', 'outgoing'] as const).map((side) => (
                  <Button
                    key={side}
                    type="button"
                    size="sm"
                    variant={direction === side ? 'secondary' : 'ghost'}
                    onClick={() => {
                      setDirectionOverride(side);
                      setBase({ kind: 'simple' });
                    }}
                  >
                    {side === 'incoming'
                      ? ui.automation.directionIncoming
                      : ui.automation.directionOutgoing}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-label text-muted-foreground">{ui.automation.fieldIcon}</span>
            <div className="grid grid-cols-8 gap-1.5">
              {ICONS.map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={icon === key}
                  onClick={() => setIcon(key)}
                  className={cn(
                    'flex size-8 items-center justify-center rounded-lg border transition-colors',
                    icon === key
                      ? 'border-ring bg-accent text-foreground'
                      : 'border-border text-muted-foreground hover:border-input',
                  )}
                >
                  <ProcessTypeGlyph icon={key} className="size-4" />
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-label text-muted-foreground">{ui.automation.fieldColor}</span>
            <div className="flex gap-2">
              {stageColorOrder.map((tone) => (
                <button
                  key={tone}
                  type="button"
                  aria-label={ui.tasks.stageColors[tone]}
                  aria-pressed={color === tone}
                  onClick={() => setColor(tone)}
                  className={cn(
                    'size-6 rounded-full border-2 transition-colors',
                    stageTone[tone].swatch,
                    color === tone ? 'border-foreground' : 'border-transparent',
                  )}
                />
              ))}
            </div>
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="text-label text-muted-foreground">{ui.automation.fieldBase}</span>
            {category === 'letter' ? (
              <span className="text-xs text-muted-foreground">{ui.automation.letterBaseHint}</span>
            ) : null}
            <Select
              value={selectedBaseValue}
              onValueChange={(value) =>
                setBase(value === 'simple' ? { kind: 'simple' } : { kind: 'copy', typeId: value })
              }
            >
              <SelectTrigger className="w-full min-w-0" aria-label={ui.automation.fieldBase}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {category === 'letter' ? null : (
                  <SelectItem value="simple">{ui.automation.baseSimple}</SelectItem>
                )}
                {baseTypes.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {ui.automation.baseCopy}: {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {ui.common.cancel}
          </Button>
          <Button disabled={!trimmed || taken || create.isPending || !canManage} onClick={submit}>
            {ui.automation.createSubmit}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
