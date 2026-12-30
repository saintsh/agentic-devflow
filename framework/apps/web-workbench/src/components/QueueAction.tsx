import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

// Keep the action with the form that owns its validation, draft and confirmation.
export const QueueActionTarget = createContext<HTMLDivElement | null>(null);

export function QueueAction({children}: {children: ReactNode}) {
  const target = useContext(QueueActionTarget);
  return target && createPortal(children, target);
}
