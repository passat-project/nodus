import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Check, ImagePlus, Trash2 } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../../../shared/auth-store.js';
import { useChatPrefs } from '../../../shared/chat/chat-prefs.js';
import { compressCustomWallpaper } from '../../../shared/chat/chat-wallpaper-upload.js';
import { PHOTO_BACKDROPS } from '../../../shared/chat/chat-wallpapers.js';
import { currentSessionEpoch } from '../../../shared/lib/session-epoch.js';

/** Миниатюра двух пузырей поверх карточки-превью фона для наглядной оценки контраста. */
function MiniBubbles({ lifted = false }: { lifted?: boolean }) {
  return (
    <span className="relative z-10 flex h-full w-full flex-col justify-center gap-1.5 p-2.5">
      <span
        className={cn(
          'h-[10px] w-[58%] rounded-[4px] bg-bubble-in',
          lifted && 'shadow-xs ring-1 ring-border/60',
        )}
      />
      <span
        className={cn(
          'ml-auto h-[10px] w-[54%] rounded-[4px] bg-bubble-out',
          lifted && 'shadow-xs ring-1 ring-border/50',
        )}
      />
    </span>
  );
}

/** Значок выбранной карточки фона в правом углу подписи. */
function ActiveCheck() {
  return (
    <span className="flex size-[16px] shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
      <Check className="size-[10px]" strokeWidth={2.5} />
    </span>
  );
}

/**
 * Сетка выбора фона мессенджера (4×3 = 12 карточек без висячих хвостов):
 * «Стандартный» (фирменный SVG-фон Nodus), «Своя картинка» и 10 размытых
 * пейзажей природы из общего каталога тем портала.
 */
export function ChatWallpaperPicker() {
  const wallpaperId = useChatPrefs((s) => s.wallpaperId);
  const customPhotoUrl = useChatPrefs((s) => s.customPhotoUrl);
  const setWallpaper = useChatPrefs((s) => s.setWallpaper);
  const setCustomPhoto = useChatPrefs((s) => s.setCustomPhoto);
  const clearCustomPhoto = useChatPrefs((s) => s.clearCustomPhoto);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadSeqRef = useRef(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  // Отменяем применение устаревшего результата сжатия при размонтировании.
  useEffect(() => {
    return () => {
      uploadSeqRef.current += 1;
    };
  }, []);

  const handleSelectWallpaper = (id: Parameters<typeof setWallpaper>[0]) => {
    uploadSeqRef.current += 1;
    setUploading(false);
    setUploadError(null);
    setWallpaper(id);
  };

  const handleClearCustomPhoto = () => {
    uploadSeqRef.current += 1;
    setUploading(false);
    setUploadError(null);
    clearCustomPhoto();
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const seq = ++uploadSeqRef.current;
    // Фиксируем эпоху и пользователя до асинхронного сжатия, чтобы фон не записался в чужую сессию.
    const epoch = currentSessionEpoch();
    const userId = useAuthStore.getState().user?.id ?? null;
    setUploadError(null);
    setUploading(true);
    try {
      const dataUrl = await compressCustomWallpaper(file);
      if (
        seq !== uploadSeqRef.current ||
        !userId ||
        currentSessionEpoch() !== epoch ||
        (useAuthStore.getState().user?.id ?? null) !== userId
      ) {
        return;
      }
      setCustomPhoto(dataUrl);
    } catch {
      if (
        seq !== uploadSeqRef.current ||
        currentSessionEpoch() !== epoch ||
        (useAuthStore.getState().user?.id ?? null) !== userId
      ) {
        return;
      }
      setUploadError(ui.chat.wallpaperCustomError);
    } finally {
      if (seq === uploadSeqRef.current) setUploading(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold text-foreground">{ui.chat.wallpaperTitle}</h2>
          <p className="text-xs leading-relaxed text-muted-foreground">{ui.chat.wallpaperHint}</p>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => void handleFileChange(e)}
          className="hidden"
        />

        {customPhotoUrl ? (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="default"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="h-[28px] gap-1.5 px-2 text-xs text-foreground"
            >
              <ImagePlus
                className="size-[14px] shrink-0 text-muted-foreground"
                strokeWidth={1.75}
              />
              <span className="optical-center">{ui.chat.wallpaperCustomReplace}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="default"
              onClick={handleClearCustomPhoto}
              className="h-[28px] gap-1 px-2 text-xs text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="size-[12px] shrink-0" strokeWidth={1.75} />
              <span className="optical-center">{ui.chat.wallpaperCustomRemove}</span>
            </Button>
          </div>
        ) : null}
      </div>

      {uploadError ? <p className="text-xs text-destructive">{uploadError}</p> : null}

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
        {/* 1. Штатный фирменный фон Nodus (по умолчанию) */}
        <button
          type="button"
          aria-pressed={wallpaperId === 'default'}
          onClick={() => handleSelectWallpaper('default')}
          className={cn(
            'group flex flex-col gap-1.5 rounded-xl border p-1.5 text-left transition-colors',
            wallpaperId === 'default'
              ? 'border-primary bg-primary/8 ring-1 ring-primary/30'
              : 'border-border/80 bg-card hover:border-input hover:bg-accent/35',
          )}
        >
          <span
            aria-hidden
            className="chat-wallpaper-default-preview relative block h-[68px] w-full overflow-hidden rounded-lg bg-chat-zone"
          >
            <MiniBubbles />
          </span>
          <span className="flex items-center justify-between gap-1.5 px-0.5">
            <span className="text-label font-medium whitespace-nowrap text-foreground">
              {ui.chat.wallpaperDefaultName}
            </span>
            {wallpaperId === 'default' ? <ActiveCheck /> : null}
          </span>
        </button>

        {/* 2. Своя загруженная картинка пользователя */}
        <button
          type="button"
          aria-pressed={wallpaperId === 'custom'}
          disabled={uploading}
          onClick={() => {
            if (customPhotoUrl) handleSelectWallpaper('custom');
            else fileInputRef.current?.click();
          }}
          className={cn(
            'group flex flex-col gap-1.5 rounded-xl border p-1.5 text-left transition-colors',
            wallpaperId === 'custom'
              ? 'border-primary bg-primary/8 ring-1 ring-primary/30'
              : 'border-border/80 bg-card hover:border-input hover:bg-accent/35',
          )}
        >
          <span
            aria-hidden
            className="relative flex h-[68px] w-full items-center justify-center overflow-hidden rounded-lg bg-muted/60"
          >
            {customPhotoUrl ? (
              <>
                <img
                  src={customPhotoUrl}
                  alt=""
                  className="absolute inset-0 h-full w-full scale-105 object-cover blur-[1.5px]"
                />
                <span className="absolute inset-0 bg-background/35" />
                <MiniBubbles lifted />
              </>
            ) : (
              <ImagePlus
                className="size-[20px] text-muted-foreground transition-colors group-hover:text-foreground"
                strokeWidth={1.5}
              />
            )}
          </span>
          <span className="flex items-center justify-between gap-1.5 px-0.5">
            <span className="text-label font-medium whitespace-nowrap text-foreground">
              {ui.chat.wallpaperCustomUpload}
            </span>
            {wallpaperId === 'custom' ? <ActiveCheck /> : null}
          </span>
        </button>

        {/* 3–12. 10 готовых пейзажей природы (320px миниатюры, Pexels License) */}
        {PHOTO_BACKDROPS.map((photo) => {
          const active = wallpaperId === photo.id;
          const meta = ui.appearance.themes[photo.id];
          return (
            <button
              key={photo.id}
              type="button"
              aria-pressed={active}
              onClick={() => handleSelectWallpaper(photo.id)}
              title={meta.name}
              className={cn(
                'group flex flex-col gap-1.5 rounded-xl border p-1.5 text-left transition-colors',
                active
                  ? 'border-primary bg-primary/8 ring-1 ring-primary/30'
                  : 'border-border/80 bg-card hover:border-input hover:bg-accent/35',
              )}
            >
              <span
                aria-hidden
                className="relative block h-[68px] w-full overflow-hidden rounded-lg bg-muted"
              >
                <img
                  src={photo.thumbUrl}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="absolute inset-0 h-full w-full scale-105 object-cover blur-[1.5px]"
                />
                <span className="absolute inset-0 bg-background/35" />
                <MiniBubbles lifted />
              </span>
              <span className="flex items-center justify-between gap-1.5 px-0.5">
                <span className="text-label font-medium whitespace-nowrap text-foreground">
                  {meta.name}
                </span>
                {active ? <ActiveCheck /> : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
