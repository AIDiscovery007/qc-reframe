import { createContext, useContext, type ReactNode } from "react";

// The workspace supplies the effect; shared/content UI never imports its engine.
export const LoadingEffectContext = createContext<(() => ReactNode) | null>(null);

export default function LoadingPlaceholder({ active = true, className = "", children, action }: {
  active?: boolean; className?: string; children: ReactNode; action?: ReactNode;
}) {
  const renderEffect = useContext(LoadingEffectContext);
  // On the editor board a loading placeholder holds back the first paint of a newly opened project (EditorBoard).
  return <span className={`loading-placeholder ${className}`} data-board-pending>
    {active && renderEffect?.()}<span className="loading-label" role="status">{children}</span>
    {action && <span className="loading-action">{action}</span>}
  </span>;
}
