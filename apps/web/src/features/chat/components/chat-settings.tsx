import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { Label } from '@nodus/ui/components/label';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { useChatPrefs, type ChatAlign } from '../../../shared/chat/chat-prefs.js';
import { ChatWallpaperPicker } from './chat-wallpaper-picker.js';
import { ChatWallpaperPreview } from './chat-wallpaper-preview.js';

/** Плитка-радио с мини-схемой ленты (модель Битрикс24 «Выравнивание
 *  сообщений»: выбор виден на превью, а не в тексте). */
function AlignTile({
  active,
  label,
  preview,
  onPick,
}: {
  active: boolean;
  label: string;
  preview: ReactNode;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onPick}
      className={cn(
        'flex w-44 flex-col gap-2 rounded-xl border p-2 text-left transition-colors',
        active
          ? 'border-primary bg-primary/8 ring-1 ring-primary/30'
          : 'border-border/80 bg-card hover:border-input hover:bg-accent/35',
      )}
    >
      <span className="flex h-20 flex-col justify-center gap-1.5 rounded-lg bg-chat-zone p-2">
        {preview}
      </span>
      <span className="flex items-center justify-between gap-1.5 px-0.5 text-label font-medium whitespace-nowrap text-foreground">
        {label}
        {active ? (
          <span className="flex size-[16px] shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-[10px]" strokeWidth={2.5} />
          </span>
        ) : null}
      </span>
    </button>
  );
}

/* Превью зеркалит пузыри ленты (#127): заливки bubble-in/bubble-out, без рамки
   (пузыри канонически без рамки — bubble.tsx). */
const bubbleIn = 'h-3 w-16 rounded-md bg-bubble-in';
const bubbleMine = 'h-3 w-16 rounded-md bg-bubble-out';

/**
 * Настройка мессенджера (подмодуль «Настройка»): персональный фон чата,
 * выравнивание сообщений с живым предпросмотром и поведение десктопных
 * уведомлений при демонстрации/записи экрана (#1844).
 * Персист — `nodus-chat-prefs-v1` (shared/chat/chat-prefs.ts).
 */
export function ChatSettings() {
  const align = useChatPrefs((s) => s.align);
  const setAlign = useChatPrefs((s) => s.setAlign);
  const suppressPopupsOnScreenBusy = useChatPrefs((s) => s.suppressPopupsOnScreenBusy);
  const setSuppressPopupsOnScreenBusy = useChatPrefs((s) => s.setSuppressPopupsOnScreenBusy);

  const pick = (value: ChatAlign) => () => setAlign(value);

  return (
    <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
      <div className="mx-auto grid max-w-[74rem] grid-cols-1 items-start gap-8 p-6 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem]">
        {/* Левая колонка: фон чата и выравнивание сообщений */}
        <div className="flex min-w-0 flex-col gap-8">
          <section>
            <ChatWallpaperPicker />
          </section>

          <section className="flex flex-col gap-3">
            <h2 className="text-sm font-semibold text-foreground">{ui.chat.alignTitle}</h2>
            <div role="radiogroup" aria-label={ui.chat.alignTitle} className="flex flex-wrap gap-3">
              <AlignTile
                active={align === 'one'}
                label={ui.chat.alignOne}
                onPick={pick('one')}
                preview={
                  <>
                    <span className={bubbleIn} />
                    <span className={bubbleMine} />
                  </>
                }
              />
              <AlignTile
                active={align === 'both'}
                label={ui.chat.alignBoth}
                onPick={pick('both')}
                preview={
                  <>
                    <span className={bubbleIn} />
                    <span className={cn(bubbleMine, 'ml-auto')} />
                  </>
                }
              />
            </div>
            <p className="max-w-xl text-xs leading-relaxed text-muted-foreground">
              {ui.chat.alignHint}
            </p>
          </section>

          <section className="flex flex-col gap-3">
            <h2 className="text-sm font-semibold text-foreground">
              {ui.chat.desktopNotificationsTitle}
            </h2>
            <div className="flex max-w-xl items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <Label
                  htmlFor="chat-suppress-popups-busy"
                  className="cursor-pointer text-sm font-medium text-foreground"
                >
                  {ui.chat.suppressPopupsOnScreenBusyLabel}
                </Label>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  {ui.chat.suppressPopupsOnScreenBusyHint}
                </p>
              </div>
              <Switch
                id="chat-suppress-popups-busy"
                checked={suppressPopupsOnScreenBusy}
                onCheckedChange={setSuppressPopupsOnScreenBusy}
                aria-label={ui.chat.suppressPopupsOnScreenBusyLabel}
                className="mt-0.5 shrink-0"
              />
            </div>
          </section>
        </div>

        {/* Правая колонка: живой предпросмотр ленты */}
        <div className="lg:sticky lg:top-6">
          <ChatWallpaperPreview />
        </div>
      </div>
    </div>
  );
}
