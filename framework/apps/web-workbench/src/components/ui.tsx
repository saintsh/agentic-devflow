import {
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Icon, type IconName } from "./Icon";
import { Link } from "../lib/router";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "violet";

const toneIcon: Record<Tone, IconName> = {
  neutral: "circle",
  info: "clock",
  success: "checkCircle",
  warning: "alert",
  danger: "xCircle",
  violet: "sparkles",
};

export function StatusBadge({
  tone = "neutral",
  children,
  icon,
  dot = false,
  className = "",
  title,
}: {
  tone?: Tone;
  children: ReactNode;
  icon?: IconName;
  dot?: boolean;
  className?: string;
  title?: string;
}) {
  return (
    <span className={`status-badge tone-${tone} ${className}`} title={title}>
      {dot ? (
        <span className="status-dot" aria-hidden="true" />
      ) : (
        <Icon name={icon ?? toneIcon[tone]} size={13} strokeWidth={2} />
      )}
      <span>{children}</span>
    </span>
  );
}

export function Panel({
  children,
  className = "",
  as: Tag = "section",
  ...rest
}: HTMLAttributes<HTMLElement> & { as?: "section" | "div" | "article" | "aside" }) {
  return (
    <Tag className={`panel ${className}`} {...rest}>
      {children}
    </Tag>
  );
}

export function PanelHeader({
  title,
  subtitle,
  action,
  icon,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  icon?: IconName;
}) {
  return (
    <div className="panel-header">
      <div className="panel-heading">
        {icon && (
          <span className="panel-icon">
            <Icon name={icon} size={17} />
          </span>
        )}
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
      </div>
      {action && <div className="panel-action">{action}</div>}
    </div>
  );
}

export function EmptyState({
  icon = "inbox",
  title,
  description,
  action,
  compact = false,
}: {
  icon?: IconName;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`empty-state ${compact ? "empty-state-compact" : ""}`}>
      <span className="empty-icon">
        <Icon name={icon} size={compact ? 20 : 26} />
      </span>
      <strong>{title}</strong>
      {description && <p>{description}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Skeleton({ width, height = 14, radius = 6, className = "" }: { width?: string | number; height?: number; radius?: number; className?: string }) {
  return (
    <span
      className={`skeleton ${className}`}
      style={{ width: width ?? "100%", height, borderRadius: radius }}
      aria-hidden="true"
    />
  );
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton-rows" role="status" aria-label="正在加载">
      {Array.from({ length: rows }).map((_, index) => (
        <div className="skeleton-row" key={index}>
          <Skeleton width={36} height={36} radius={10} />
          <div className="skeleton-lines">
            <Skeleton width={`${56 + ((index * 17) % 28)}%`} height={13} />
            <Skeleton width={`${30 + ((index * 11) % 24)}%`} height={11} />
          </div>
          <Skeleton width={70} height={24} radius={999} />
        </div>
      ))}
    </div>
  );
}

export function ErrorState({
  title = "这部分内容暂时没有加载出来",
  message,
  onRetry,
  compact = false,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
  compact?: boolean;
}) {
  return (
    <div className={`error-state ${compact ? "error-state-compact" : ""}`} role="alert">
      <span className="error-icon">
        <Icon name="alert" size={20} />
      </span>
      <div>
        <strong>{title}</strong>
        {message && <p>{message}</p>}
      </div>
      {onRetry && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
          <Icon name="refresh" size={14} /> 重试
        </button>
      )}
    </div>
  );
}

export function IconButton({
  label,
  icon,
  className = "",
  size = 16,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: IconName; size?: number }) {
  return (
    <button type="button" className={`icon-button ${className}`} aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: IconName;
  count?: number | string;
  href?: string;
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  variant = "line",
  className = "",
}: {
  items: Array<TabItem<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  variant?: "line" | "pill" | "segment";
  className?: string;
}) {
  const baseId = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % items.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    refs.current[next]?.focus();
    onChange(items[next]!.id);
  };

  return (
    <div className={`tabs tabs-${variant} ${className}`} role="tablist" aria-label={ariaLabel}>
      {items.map((item, index) => {
        const active = item.id === value;
        const tabId = `${baseId}-tab-${item.id}`;
        const panelId = `${baseId}-panel-${item.id}`;
        const content = (
          <>
            {item.icon && <Icon name={item.icon} size={15} />}
            <span>{item.label}</span>
            {item.count !== undefined && <span className="tab-count">{item.count}</span>}
          </>
        );
        return item.href ? (
          <Link
            key={item.id}
            to={item.href}
            className={`tab ${active ? "is-active" : ""}`}
            aria-current={active ? "page" : undefined}
            role="tab"
            aria-selected={active}
            id={tabId}
          >
            {content}
          </Link>
        ) : (
          <button
            key={item.id}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="tab"
            id={tabId}
            aria-selected={active}
            aria-controls={panelId}
            tabIndex={active ? 0 : -1}
            className={`tab ${active ? "is-active" : ""}`}
            onClick={() => onChange(item.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {content}
          </button>
        );
      })}
    </div>
  );
}

export function Progress({ value, tone = "info", label }: { value: number; tone?: Tone; label?: string }) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div
      className={`progress tone-${tone}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      aria-label={label}
    >
      <span style={{ width: `${clamped}%` }} />
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-copy">
        {eyebrow && <div className="page-eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  );
}

export function SectionLabel({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <div className="section-label">
      <span>{children}</span>
      {count !== undefined && <span className="section-count">{count}</span>}
    </div>
  );
}

export function RelativeTime({ iso, fallback = "刚刚" }: { iso?: string; fallback?: string }) {
  if (!iso) return <span>{fallback}</span>;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return <span>{fallback}</span>;
  const delta = Date.now() - date.getTime();
  const minutes = Math.round(delta / 60_000);
  let label: string;
  if (minutes < 1) label = "刚刚";
  else if (minutes < 60) label = `${minutes} 分钟前`;
  else if (minutes < 60 * 24) label = `${Math.round(minutes / 60)} 小时前`;
  else label = date.toLocaleDateString("zh-CN", { month: "short", day: "numeric" });
  return <time dateTime={iso} title={date.toLocaleString("zh-CN")}>{label}</time>;
}
