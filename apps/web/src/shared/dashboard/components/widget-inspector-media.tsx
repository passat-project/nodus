import { useRef, useState } from 'react';
import { Link2, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { ui, type DashboardWidget, type MediaWidgetItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Switch } from '@nodus/ui/components/switch';

import { useDashboardRuntime } from '../model/dashboard-runtime.js';

type MediaConfig = Extract<DashboardWidget, { kind: 'media' }>;

/**
 * Секция инспектора медиа-виджета «Изображение / Галерея» (Р9 #1466):
 * режим (`single`/`carousel`/`grid`), заполнение, автопролистывание,
 * добавление внешней ссылки с флагом адвент-календаря и загрузка фото с компьютера.
 */
export function WidgetInspectorMedia({
  widget,
  onChange,
}: {
  widget: MediaConfig;
  onChange: (next: DashboardWidget) => void;
}) {
  const runtime = useDashboardRuntime();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [urlDraft, setUrlDraft] = useState('');
  const [cacheBustDaily, setCacheBustDaily] = useState(true);
  const [uploading, setUploading] = useState(false);

  const addUrlItem = () => {
    const trimmed = urlDraft.trim();
    if (!trimmed) return;
    if (
      !trimmed.startsWith('http://') &&
      !trimmed.startsWith('https://') &&
      !trimmed.startsWith('/')
    ) {
      toast.error(ui.reports.labels.mediaInvalidUrl);
      return;
    }
    const item: MediaWidgetItem = {
      id: `m-${crypto.randomUUID().slice(0, 8)}`,
      source: 'url',
      url: trimmed,
      cacheBustDaily,
    };
    onChange({ ...widget, items: [...widget.items, item].slice(0, 24) });
    setUrlDraft('');
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !runtime.uploadMedia) return;
    setUploading(true);
    try {
      const added: MediaWidgetItem[] = [];
      for (const file of Array.from(files).slice(0, 24 - widget.items.length)) {
        const res = await runtime.uploadMedia(file);
        added.push({
          id: `m-${crypto.randomUUID().slice(0, 8)}`,
          source: 'file',
          fileId: res.fileId,
          caption: file.name.replace(/\.[^.]+$/, ''),
        });
      }
      if (added.length > 0) {
        onChange({ ...widget, items: [...widget.items, ...added].slice(0, 24) });
      }
    } catch {
      toast.error(ui.reports.labels.mediaUploadError);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const updateItem = (id: string, patch: Partial<MediaWidgetItem>) => {
    onChange({
      ...widget,
      items: widget.items.map((item) =>
        item.id === id ? ({ ...item, ...patch } as MediaWidgetItem) : item,
      ),
    });
  };

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">
            {ui.reports.media.displayModeLabel}
          </label>
          <Select
            value={widget.displayMode}
            onValueChange={(v) =>
              onChange({ ...widget, displayMode: v as MediaConfig['displayMode'] })
            }
          >
            <SelectTrigger className="h-8 w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="single">{ui.reports.media.displayModes.single}</SelectItem>
              <SelectItem value="carousel">{ui.reports.media.displayModes.carousel}</SelectItem>
              <SelectItem value="grid">{ui.reports.media.displayModes.grid}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">{ui.reports.media.fitLabel}</label>
          <Select
            value={widget.fit}
            onValueChange={(v) => onChange({ ...widget, fit: v as MediaConfig['fit'] })}
          >
            <SelectTrigger className="h-8 w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="cover">{ui.reports.media.fitCover}</SelectItem>
              <SelectItem value="contain">{ui.reports.media.fitContain}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {widget.displayMode === 'carousel' ? (
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">{ui.reports.media.autoPlayLabel}</label>
          <Input
            type="number"
            min={0}
            max={30}
            value={widget.autoPlaySeconds}
            onChange={(e) =>
              onChange({
                ...widget,
                autoPlaySeconds: Math.max(0, Math.min(30, Number(e.target.value) || 0)),
              })
            }
            className="h-8 text-xs"
          />
        </div>
      ) : null}

      {/* Добавление по внешней ссылке (адвент-календарь) */}
      <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-2.5">
        <label className="text-xs font-medium text-muted-foreground">
          {ui.reports.media.urlLabel}
        </label>
        <div className="flex gap-1.5">
          <Input
            value={urlDraft}
            placeholder={ui.reports.media.urlPlaceholder}
            onChange={(e) => setUrlDraft(e.target.value)}
            className="h-8 flex-1 text-xs"
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 border border-border"
            onClick={addUrlItem}
          >
            <Link2 className="size-4" />
          </Button>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">{ui.reports.media.cacheBustDaily}</span>
          <Switch checked={cacheBustDaily} onCheckedChange={setCacheBustDaily} />
        </div>
      </div>

      {/* Загрузка фото с компьютера */}
      {runtime.uploadMedia ? (
        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="hidden"
            onChange={(e) => void handleUploadFiles(e.target.files)}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={uploading || widget.items.length >= 24}
            onClick={() => fileInputRef.current?.click()}
            className="w-full border border-border"
          >
            <Upload className="mr-1.5 size-4" />
            {ui.reports.media.uploadPhoto}
          </Button>
        </div>
      ) : null}

      {/* Список элементов галереи */}
      {widget.items.length > 0 ? (
        <div className="space-y-2">
          {widget.items.map((item, idx) => (
            <div key={item.id} className="space-y-1.5 rounded-lg border border-border bg-card p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[11px] text-muted-foreground">
                  #{idx + 1} ·{' '}
                  {item.source === 'url'
                    ? item.url
                    : `${ui.reports.labels.mediaFilePrefix} ${item.fileId.slice(0, 8)}`}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={ui.reports.aria.removeImage}
                  onClick={() =>
                    onChange({ ...widget, items: widget.items.filter((i) => i.id !== item.id) })
                  }
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
              <Input
                value={item.caption ?? ''}
                placeholder={ui.reports.media.captionLabel}
                onChange={(e) => updateItem(item.id, { caption: e.target.value || undefined })}
                className="h-8 text-xs"
              />
              <Input
                value={item.linkTo ?? ''}
                placeholder={ui.reports.media.linkToLabel}
                onChange={(e) =>
                  updateItem(item.id, { linkTo: e.target.value.trim() || undefined })
                }
                className="h-8 text-xs"
              />
              {item.source === 'url' ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground">
                    {ui.reports.media.cacheBustDaily}
                  </span>
                  <Switch
                    checked={item.cacheBustDaily}
                    onCheckedChange={(checked) => updateItem(item.id, { cacheBustDaily: checked })}
                  />
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
