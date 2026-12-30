import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon";

export type ToastTone = "info" | "success" | "warn" | "danger";

export interface ToastInput {
  tone?: ToastTone;
  title: string;
  detail?: string;
  undoLabel?: string;
  onUndo?: () => void | Promise<void>;
  duration?: number;
}

interface ToastItem extends ToastInput {
  id: number;
}

interface ToastApi {
  push: (input: ToastInput) => number;
  dismiss: (id: number) => void;
  setOutlet: (element: HTMLDivElement | null) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const toneIcon: Record<ToastTone, IconName> = {
  info: "sparkles",
  success: "check",
  warn: "alert",
  danger: "alert",
};

export function useToast(): ToastApi {
  const value = useContext(ToastContext);
  if (!value) throw new Error("useToast must be used inside ToastProvider");
  return value;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
    setItems((previous) => previous.filter((item) => item.id !== id));
  }, []);

  const push = useCallback(
    (input: ToastInput) => {
      const id = ++seq.current;
      setItems((previous) => [...previous.slice(-3), { ...input, id }]);
      const timer = window.setTimeout(() => dismiss(id), input.duration ?? 6000);
      timers.current.set(id, timer);
      return id;
    },
    [dismiss],
  );

  const [outlet, setOutlet] = useState<HTMLDivElement | null>(null);
  const api = useMemo<ToastApi>(() => ({ push, dismiss, setOutlet }), [push, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(<div className="toasts" aria-live="polite" aria-atomic="false">
        {items.map((item) => {
          const tone = item.tone ?? "info";
          return (
            <div key={item.id} className={"toast " + tone} role="status">
              <span className="t-icon">
                <Icon name={toneIcon[tone]} size={14} />
              </span>
              <div className="t-main">
                <strong>{item.title}</strong>
                {item.detail && <small>{item.detail}</small>}
              </div>
              <div className="t-actions">
                {item.onUndo && (
                  <button
                    type="button"
                    className="t-undo"
                    onClick={() => {
                      dismiss(item.id);
                      void Promise.resolve(item.onUndo?.()).catch(() => undefined);
                    }}
                  >
                    {item.undoLabel ?? "撤销"}
                  </button>
                )}
                <button
                  type="button"
                  className="t-close"
                  aria-label="关闭提示"
                  onClick={() => dismiss(item.id)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            </div>
          );
        })}
      </div>, outlet ?? document.body)}
    </ToastContext.Provider>
  );
}

export interface ConfirmOptions {
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  tone?: "primary" | "danger";
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  title,
  body,
  confirmLabel = "确认",
  tone = "primary",
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  tone?: "primary" | "danger";
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="ops-confirm"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onCancel();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <h2>{title}</h2>
      <div className="ops-confirm-content">{body}</div>
      <div className="wb-line">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className={"btn" + (tone === "danger" ? " btn-danger" : "")}
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? "处理中…" : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

export function useConfirm(scope?: string) {
  const [pending, setPending] = useState<ConfirmOptions | null>(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => { setPending(null); }, [scope]);
  const ask = useCallback((options: ConfirmOptions) => setPending(options), []);
  const close = useCallback(() => {
    if (!busy) setPending(null);
  }, [busy]);
  const confirm = useCallback(async () => {
    if (!pending || busy) return;
    setBusy(true);
    try {
      await pending.onConfirm();
      setPending(null);
    } finally {
      setBusy(false);
    }
  }, [pending, busy]);
  const element = pending ? (
    <ConfirmDialog
      {...pending}
      busy={busy}
      onConfirm={() => void confirm()}
      onCancel={close}
    />
  ) : null;
  return { ask, element };
}
