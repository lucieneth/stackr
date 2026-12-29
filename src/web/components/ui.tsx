import { ChevronDown, CircleAlert, Info, LoaderCircle, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react';
import { messageOf } from '../lib/api.ts';
import type { Action, Loaded } from '../lib/hooks.ts';
import { useTexts } from '../lib/i18n.ts';

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

const LOOKS = {
  main: 'bg-main text-main-ink hover:bg-main-hover font-bold',
  normal: 'bg-raised text-ink hover:bg-raised-hover font-semibold',
  quiet: 'text-muted hover:bg-raised hover:text-ink font-semibold',
  danger: 'bg-bad text-[#330806] hover:bg-[#ffaca8] font-bold',
};
interface ButtonLook {
  look?: keyof typeof LOOKS;
  small?: boolean;
  icon?: LucideIcon;
}
export const buttonClass = (look: keyof typeof LOOKS, small?: boolean) =>
  cx(
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-full whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50',
    small ? 'min-h-10 px-4 text-sm sm:min-h-9' : 'min-h-11 px-5',
    LOOKS[look],
  );

export function Button({ look = 'normal', small, icon: Icon, busy, className, children, disabled, ...rest }: ComponentProps<'button'> & ButtonLook & { busy?: boolean }) {
  return (
    <button type="button" {...rest} disabled={disabled || busy} aria-busy={busy || undefined} className={cx(buttonClass(look, small), className)}>
      {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : Icon && <Icon className="size-4" aria-hidden />}
      {children}
    </button>
  );
}

/** A button with a picture only. The label is read aloud and shown as a hint. */
export function IconButton({ icon: Icon, label, className, ...rest }: Omit<ComponentProps<'button'>, 'children'> & { icon: LucideIcon; label: string }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      {...rest}
      className={cx('inline-flex size-10 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-raised-hover hover:text-ink', className)}
    >
      <Icon className="size-4.5" aria-hidden />
    </button>
  );
}

const INPUT = 'w-full min-h-11 rounded-xl border border-line bg-page px-3.5 text-ink disabled:opacity-60';

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (props: { id: string; 'aria-describedby'?: string }) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      {children(hint ? { id, 'aria-describedby': `${id}-note` } : { id })}
      {hint && (
        <p id={`${id}-note`} className="text-sm text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

export function TextArea({ className, ...rest }: ComponentProps<'textarea'>) {
  return <textarea autoComplete="off" autoCapitalize="none" spellCheck={false} {...rest} className={cx(INPUT, 'py-2.5', className)} />;
}

export function TextInput({ className, ...rest }: ComponentProps<'input'>) {
  return <input type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} {...rest} className={cx(INPUT, className)} />;
}

export function Select({ children, ...rest }: ComponentProps<'select'>) {
  return (
    <span className="relative block">
      <select {...rest} className={cx(INPUT, 'appearance-none pr-9')}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
    </span>
  );
}

/** Only for rows that already say what they are, the label is not visible. */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label title={label} className={cx('flex min-h-10 items-center px-1', disabled && 'opacity-60')}>
      <input type="checkbox" role="switch" className="peer sr-only" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span
        aria-hidden
        className="flex h-6 w-10 shrink-0 items-center rounded-full border border-line bg-page p-0.5 transition-colors peer-checked:border-main peer-checked:bg-main peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-main [&>span]:bg-muted peer-checked:[&>span]:translate-x-4 peer-checked:[&>span]:bg-main-ink"
      >
        <span className="size-4.5 rounded-full transition-transform" />
      </span>
      <span className="sr-only">{label}</span>
    </label>
  );
}

const NOTICE = {
  info: { icon: Info, look: 'bg-panel', color: 'text-main' },
  warn: { icon: TriangleAlert, look: 'bg-warn/10', color: 'text-warn' },
  bad: { icon: CircleAlert, look: 'bg-bad/10', color: 'text-bad' },
};
export function Notice({ kind = 'info', action, children }: { kind?: keyof typeof NOTICE; action?: ReactNode; children: ReactNode }) {
  const { icon: Icon, look, color } = NOTICE[kind];
  return (
    <div role={kind === 'bad' ? 'alert' : undefined} className={cx('flex flex-wrap items-center gap-3 rounded-xl px-4 py-3', look)}>
      <Icon className={cx('size-5 shrink-0', color)} aria-hidden />
      <div className="min-w-0 flex-1 basis-48 break-words">{children}</div>
      {action}
    </div>
  );
}

export function Failure({ of, retry }: { of: unknown; retry?: () => void }) {
  const t = useTexts();
  if (!of) return null;
  return (
    <Notice kind="bad" action={retry && <Button small onClick={retry}>{t.tryAgain}</Button>}>
      {messageOf(t, of)}
    </Notice>
  );
}

export function Loading() {
  const t = useTexts();
  return (
    <p role="status" className="flex items-center gap-2 py-6 text-muted">
      <LoaderCircle className="size-4 animate-spin" aria-hidden /> {t.loading}
    </p>
  );
}

/** Shows loading or the error until there is something to show. */
export function LoadState({ of }: { of: Pick<Loaded<unknown>, 'failure' | 'reload'> }) {
  return of.failure ? <Failure of={of.failure} retry={() => void of.reload()} /> : <Loading />;
}

/** The browser keeps the focus inside, closes it with Escape and gives the focus back. */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const t = useTexts();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100vw-1.5rem)] max-w-lg overflow-y-auto rounded-2xl bg-panel p-5 text-ink shadow-2xl sm:p-6"
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <h2 id={titleId} className="min-w-0 font-title text-xl font-bold break-words">
          {title}
        </h2>
        <IconButton icon={X} label={t.close} onClick={onClose} className="-mt-1.5 -mr-1.5" />
      </div>
      {children}
    </dialog>
  );
}

/** A form in a dialog. It closes when the action goes well and shows the reason when it does not. */
export function DialogForm(props: { title: string; submit: string; danger?: boolean; action: Action; onSubmit: () => Promise<unknown>; onClose: () => void; /** After a success, instead of closing. */ onDone?: () => void; extra?: ReactNode; children?: ReactNode }) {
  const t = useTexts();
  return (
    <Dialog title={props.title} onClose={props.onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void props.action.run(props.onSubmit).then((ok) => ok && (props.onDone ?? props.onClose)());
        }}
      >
        {props.children}
        <Failure of={props.action.failure} />
        <div className="mt-1 flex flex-wrap justify-end gap-2">
          {props.extra}
          <Button look="quiet" onClick={props.onClose}>
            {t.cancel}
          </Button>
          <Button type="submit" look={props.danger ? 'danger' : 'main'} busy={props.action.busy}>
            {props.submit}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
