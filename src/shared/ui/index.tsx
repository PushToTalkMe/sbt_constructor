/** Small design-system components. Styling: ui.module.css; colours: shared/theme/tokens.css. */
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon } from './Icon';
import type { IconName } from './icons';
import s from './ui.module.css';

export { Icon };
export type { IconName };

const cx = (...names: Array<string | false | undefined>) => names.filter(Boolean).join(' ');

type Variant = 'default' | 'primary' | 'soft' | 'ghost' | 'danger';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'sm' | 'md' | 'lg';
  icon?: IconName;
  iconOnly?: boolean;
}

export function Button({ variant = 'default', size = 'md', icon, iconOnly, className, children, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(s.btn, variant !== 'default' && s[variant], size !== 'md' && s[size], iconOnly && s.icon, className)}
      {...rest}
    >
      {icon && <Icon name={icon} size={size === 'lg' ? 18 : 16} />}
      {children}
    </button>
  );
}

type Tone = 'default' | 'ok' | 'warn' | 'bad' | 'accent';

export function Chip({ tone = 'default', icon, children, onClick, title }: { tone?: Tone; icon?: IconName; children: ReactNode; onClick?: () => void; title?: string }) {
  const cls = cx(s.chip, tone !== 'default' && s[tone]);
  const body = <>{icon && <Icon name={icon} size={13} />}{children}</>;
  return onClick
    ? <button type="button" className={cls} onClick={onClick} title={title}>{body}</button>
    : <span className={cls} title={title}>{body}</span>;
}

/** Coloured language code of a track: colour index 1 = reference, 2–4 = other tracks. */
export function LangBadge({ lang, color }: { lang: string; color: number }) {
  return <span className={s.lang} style={{ ['--c' as string]: `var(--track-${color})` }}>{lang.split('-')[0]}</span>;
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: Array<{ value: T; label: ReactNode }>;
  onChange: (value: T) => void;
  label?: string;
}) {
  return (
    <div className={s.seg} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className={s.toggle} onClick={() => onChange(!checked)} />;
}

export const uiClass = { select: s.select, input: s.input, label: s.label };
