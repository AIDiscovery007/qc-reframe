import type { ReactNode, Ref } from "react";

/**
 * The one waiting surface of the workspace: a soft light drifting over a quiet fill (results.css). It is CSS only and
 * animates nothing but transform and opacity, so the compositor plays it at the display's own frame rate with no canvas,
 * no per-frame script and no edge. Reduced motion stills it with every other animation (style.css).
 */
export default function LoadingEffect({ className = "", ref, children, ...props }: {
  className?: string; ref?: Ref<HTMLSpanElement>; children?: ReactNode; "data-phase"?: string;
  onAnimationEnd?: React.AnimationEventHandler<HTMLSpanElement>; onTransitionEnd?: React.TransitionEventHandler<HTMLSpanElement>;
}) {
  return <span {...props} ref={ref} className={`loading-effect ${className}`} aria-hidden="true">
    <span className="loading-glow" />{children}
  </span>;
}
