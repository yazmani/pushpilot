import clsx from 'clsx';
import { ImagePlus, SendHorizontal, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { formatBytes } from '@/core/utils/format';
import { IconButton } from './Button';
import { onRadioKeyDown } from './radio';
import { i18n } from '#i18n';

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={clsx('flex cursor-pointer items-start gap-4 py-3.5', disabled && 'pointer-events-none opacity-50')}>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-ink">{label}</span>
        {hint && <span className="mt-0.5 block text-xs leading-relaxed text-muted">{hint}</span>}
      </span>
      <input
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
      />
      <span
        aria-hidden="true"
        className={clsx(
          'relative mt-0.5 h-[22px] w-[38px] shrink-0 rounded-full transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent',
          checked ? 'bg-accent' : 'bg-line',
        )}
      >
        <span
          className={clsx(
            'absolute start-0 top-[3px] size-4 rounded-full bg-white shadow-sm transition-transform',
            checked ? 'translate-x-[19px] rtl:-translate-x-[19px]' : 'translate-x-[3px] rtl:-translate-x-[3px]',
          )}
        />
      </span>
    </label>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
  ariaLabel,
}: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (v: T) => void;
  className?: string;
  ariaLabel?: string;
}) {
  const activeIndex = options.findIndex((o) => o.value === value);
  return (
    <div className={clsx('flex rounded-xl bg-sunken p-[3px]', className)} role="radiogroup" aria-label={ariaLabel}>
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          title={o.title}
          aria-checked={i === activeIndex}
          tabIndex={i === (activeIndex >= 0 ? activeIndex : 0) ? 0 : -1}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onRadioKeyDown(e, i, options.length, (next) => onChange(options[next]!.value))}
          className={clsx(
            'flex h-7 flex-1 items-center justify-center gap-1.5 rounded-[9px] px-2.5 text-xs font-semibold transition-colors',
            i === activeIndex ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const fieldClass =
  'rounded-xl border border-line bg-surface px-3 text-sm outline-none transition-colors placeholder:text-faint focus:border-accent';

/** Bottom-docked message box used by chats and SMS threads. Enter sends, Shift+Enter breaks. */
/**
 * The message box under a conversation. With `onPhoto`, it also takes one
 * photo: pasted into the box or picked with the button beside it.
 */
export function MessageComposer({
  value,
  onChange,
  onSend,
  placeholder,
  busy,
  photo,
  onPhoto,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  placeholder: string;
  busy?: boolean;
  photo?: File | null;
  onPhoto?: (file: File | null) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const take = (files: Iterable<File> | null) => {
    const image = [...(files ?? [])].find((f) => f.type.startsWith('image/'));
    if (image) onPhoto?.(image);
    return !!image;
  };
  return (
    <form
      className="flex shrink-0 flex-col gap-2 border-t border-line bg-surface/60 p-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
        ref.current?.focus();
      }}
    >
      {photo && onPhoto && (
        <div className="flex items-center gap-2.5 rounded-xl border border-line bg-surface px-2 py-1.5">
          <PhotoThumb file={photo} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{photo.name || i18n.t('send.pastedImage')}</span>
            <span className="block text-2xs text-muted">{formatBytes(photo.size)}</span>
          </span>
          {!busy && (
            <IconButton label={i18n.t('sms.removePhoto')} className="size-7" onClick={() => onPhoto(null)}>
              <X size={14} />
            </IconButton>
          )}
        </div>
      )}
      <div className="flex items-end gap-2">
        {onPhoto && (
          <>
            <IconButton label={i18n.t('sms.addPhoto')} onClick={() => picker.current?.click()} className="size-10 rounded-xl">
              <ImagePlus size={17} />
            </IconButton>
            <input
              ref={picker}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                take(e.target.files);
                e.target.value = '';
              }}
            />
          </>
        )}
        <textarea
          dir="auto"
          ref={ref}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onPaste={(e) => {
            if (onPhoto && take(e.clipboardData.files)) e.preventDefault();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
          rows={1}
          placeholder={placeholder}
          aria-label={placeholder}
          className={clsx(fieldClass, 'max-h-28 min-h-10 flex-1 resize-none py-2.5 [field-sizing:content]')}
        />
        <IconButton
          label={i18n.t('tabs.send')}
          type="submit"
          tone="accent"
          disabled={busy || (!value.trim() && !photo)}
          className="size-10 rounded-xl"
        >
          <SendHorizontal size={17} />
        </IconButton>
      </div>
    </form>
  );
}

/** A small preview of a photo about to be sent. */
function PhotoThumb({ file }: { file: File }) {
  const img = useRef<HTMLImageElement>(null);
  // The object URL is created and revoked together, straight on the element.
  useEffect(() => {
    if (!img.current) return;
    const url = URL.createObjectURL(file);
    img.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <img ref={img} alt={file.name} className="size-9 shrink-0 rounded-lg object-cover" />;
}
