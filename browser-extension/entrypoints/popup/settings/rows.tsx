import { usePopupPortal } from "../popup-container";
import type { ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "../../../lib/utils";

/** A settings group: one small title, then rows split by hairlines. */
export function Section({ title, aside, children, className, label, busy }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string; label?: string; busy?: boolean }) {
  return <section className={cn("mb-7 last:mb-0", className)} aria-label={label} aria-busy={busy}>
    {title && <div className="mb-1 flex h-7 items-center justify-between gap-2 text-xs text-muted-foreground"><h3 className="m-0 text-xs font-normal leading-5">{title}</h3>{aside}</div>}
    <div className="divide-y divide-border">{children}</div>
  </section>;
}

/** Label on the left, its control on the right; `hint` is one short muted line, never an explanation. */
export function Row({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children?: ReactNode; className?: string }) {
  return <div className={cn("settings-row-item flex min-h-13 flex-wrap items-center gap-x-4 gap-y-2 py-2.5", className)}>
    <div className="min-w-0 flex-1">
      <div className="truncate whitespace-nowrap text-sm">{label}</div>
      {hint && <div className="truncate text-xs text-muted-foreground">{hint}</div>}
    </div>
    <div className="flex min-w-0 max-w-full shrink-0 items-center gap-2">{children}</div>
  </div>;
}

/** Pill choices; `dot` marks an item that needs attention with a colour class. */
export function Chips<T extends string>({ value, items, onChange, label, disabled, dot }: {
  value: T; items: { value: T; label: string }[]; onChange(value: T): void; label: string; disabled?: boolean; dot?: (value: T) => string | undefined;
}) {
  // Busy chips stay focusable (aria-disabled): a disabled button would drop the keyboard focus that chose it.
  return <ToggleGroup aria-label={label} className="flex-wrap gap-1" size="sm" value={[value]}
    onValueChange={(next: string[]) => { if (!disabled && next[0] && next[0] !== value) onChange(next[0] as T); }}>
    {items.map(item => <ToggleGroupItem key={item.value} value={item.value} aria-label={item.label} aria-disabled={disabled || undefined}
      className="rounded-full px-3 aria-disabled:cursor-default aria-disabled:opacity-64 data-pressed:bg-primary data-pressed:text-primary-foreground">
      {item.label}{dot?.(item.value) && <span aria-hidden="true" className={cn("size-1.5 rounded-full", dot(item.value))} />}
    </ToggleGroupItem>)}
  </ToggleGroup>;
}

export function Tip({ tip, children }: { tip: string; children: ReactNode }) {
  const portal = usePopupPortal();
  return <Tooltip><TooltipTrigger render={<span className="inline-flex" />}>{children}</TooltipTrigger><TooltipPopup portalProps={portal}>{tip}</TooltipPopup></Tooltip>;
}

/** A coloured state dot with its state as the accessible name. */
export function StatusDot({ tone, label }: { tone: "success" | "busy" | "error" | "idle"; label: string }) {
  return <span role="img" aria-label={label} title={label} className={cn("size-2 shrink-0 rounded-full",
    tone === "success" ? "bg-success" : tone === "busy" ? "animate-pulse bg-warning" : tone === "error" ? "bg-destructive" : "bg-muted-foreground/40")} />;
}
