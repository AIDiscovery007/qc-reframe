import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { request } from '../../lib/client';
import { newReminderState, reconcileToast, reminderSummary, type ReminderPreferences, type TaskNotice } from '../../lib/task-reminders';
import { isReminderVisible } from '../../lib/reminder-visibility';
import Icon from "./Icon";
import { Button } from "./ui/button";

export type ReminderView = { unread: TaskNotice[]; preferences: ReminderPreferences; desktop: string; audioSupported: boolean; connectionError: string; audioError: string; toast?: TaskNotice[] };
export function useTaskReminders(root: RefObject<HTMLDivElement | null>) {
  const [value, setValue] = useState<ReminderView>({ unread: [], preferences: newReminderState().preferences, desktop: '', audioSupported: true, connectionError: '', audioError: '' });
  const [toast, setToast] = useState<TaskNotice[]>([]);
  const toastRef = useRef(toast);
  useEffect(() => { toastRef.current = toast; }, [toast]);
  useEffect(() => {
    const viewId = crypto.randomUUID();
    let stopped = false, inFlight = false;
    const refresh = async () => {
      if (inFlight || stopped) return;
      inFlight = true;
      const visible = !document.hidden && document.hasFocus() && !!root.current?.getClientRects().length;
      const dialogs = [...(root.current?.querySelectorAll<HTMLDialogElement>('dialog[open]') || [])];
      // A gallery original is the visible result; other modal contents still obscure result surfaces.
      const scope = dialogs.length ? dialogs.length === 1 && dialogs[0]!.matches('.gallery-preview') ? dialogs[0] : null : root.current;
      const seen = visible ? [...(scope?.querySelectorAll<HTMLElement>('[data-reminder-task]') || [])].filter(isReminderVisible).map(element => element.dataset.reminderTask!).filter(Boolean) : [];
      try {
        const next = await request<ReminderView>({ type: 'alchemy:reminder-view', viewId, visible, seen });
        if (!stopped && next) {
          setValue(next);
          setToast(current => reconcileToast(current, next.toast, next.unread, seen));
        }
      } catch { /* Existing connection feedback remains authoritative. */ }
      finally { inFlight = false; }
    };
    const timer = setInterval(() => { if (!document.hidden && document.hasFocus() || toastRef.current.length) void refresh(); }, 1000);
    const onChange = () => { void refresh(); };
    document.addEventListener('visibilitychange', onChange); window.addEventListener('focus', onChange); window.addEventListener('blur', onChange);
    void refresh();
    return () => {
      stopped = true; clearInterval(timer);
      document.removeEventListener('visibilitychange', onChange); window.removeEventListener('focus', onChange); window.removeEventListener('blur', onChange);
      void request({ type: 'alchemy:reminder-view', viewId, visible: false, seen: [] }).catch(() => {});
    };
  }, [root]);
  return { ...value, toast, dismiss: () => setToast([]) };
}

export function ReminderToast({ notices, onClose, onOpen, container }: { container?: Element | null; notices: TaskNotice[]; onClose(): void; onOpen(notice?: TaskNotice): void }) {
  const element = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(() => onClose());
  useEffect(() => {
    const node = element.current!;
    node.showPopover?.();
    let remaining = 5000, previous = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      if (!document.hidden && document.hasFocus() && !node.matches(':hover') && !node.contains((node.getRootNode() as Document | ShadowRoot).activeElement)) remaining -= now - previous;
      previous = now;
      if (remaining <= 0) close();
    }, 100);
    return () => { clearInterval(timer); node.hidePopover?.(); };
  }, [notices, container]);
  const content = <div ref={element} popover="manual" className="reminder-toast">
    <span role="status" aria-live="polite">{reminderSummary(notices)}</span>
    <Button variant="ghost" size="xs" onClick={() => { onOpen(notices.length === 1 ? notices[0] : undefined); onClose(); }}>查看</Button>
    <Button variant="ghost" size="icon-sm" aria-label="关闭任务提醒" onClick={onClose}><Icon name="close" /></Button>
  </div>;
  return container ? createPortal(content, container) : content;
}
