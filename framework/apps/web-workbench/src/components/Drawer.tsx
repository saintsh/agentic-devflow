import { useLayoutEffect, useRef, type ReactNode } from "react";

export function Drawer({ title, close, children, centered, panelClass }: { centered?: boolean; title: string; close: () => void; children: ReactNode; panelClass?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    if (centered) dialog.querySelector("input")?.focus();
    return () => dialog.close();
  }, [centered]);
  return <dialog ref={ref} className={centered ? "wb-drawer flow-modal" : "wb-drawer"} aria-label={title}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className={"drawer-panel" + (panelClass ? " " + panelClass : "")}>{children}</div>
  </dialog>;
}
