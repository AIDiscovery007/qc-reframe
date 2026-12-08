import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { request } from '../../lib/client';
import { newReminderState, REMINDER_TONES, reconcileToast, reminderSummary, type ReminderPreferences, type TaskNotice } from '../../lib/task-reminders';
import { isReminderVisible } from '../../lib/reminder-visibility';
import SelectField from './SelectField';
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

export function ReminderSettings() {
  const [value, setValue] = useState<ReminderView>();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    let stopped = false;
    void request<ReminderView>({ type: 'alchemy:reminder-get' }).then(next => { if (!stopped) setValue(next); }, (error: unknown) => { if (!stopped) setError(error instanceof Error ? error.message : String(error)); });
    return () => { stopped = true; };
  }, []);
  const change = async (preferences: ReminderPreferences) => {
    setBusy(true); setError('');
    try { setValue(await request<ReminderView>({ type: 'alchemy:reminder-settings', preferences })); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  const test = async () => {
    setBusy(true); setError('');
    try { setValue(await request<ReminderView>({ type: 'alchemy:reminder-test' })); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return <section aria-labelledby="reminder-title"><h3 id="reminder-title">任务提醒</h3>
    <p className="fine">离开 Reframe 时发送一次静默提醒。</p>
    {value && <>
      <div className="settings-row"><span>界面与未读标记</span><span className="settings-label">默认开启</span></div>
      <div className="settings-row"><span>桌面提醒</span><span className="settings-label">{value.desktop === 'granted' ? '已允许' : value.desktop === 'denied' ? '系统已关闭' : '此浏览器暂不支持'}</span></div>
      {value.desktop !== 'granted' && <p className="fine">桌面通知未授权，请检查系统权限。</p>}
      <label className="settings-row reminder-switch"><span>完成提示音</span><input type="checkbox" role="switch" checked={value.preferences.sound} disabled={busy || !value.audioSupported} onChange={event => void change({ ...value.preferences, sound: event.target.checked })} /></label>
      {value.preferences.sound && <div className="reminder-sound-controls">
        <SelectField label="提示音" value={value.preferences.tone} disabled={busy} onChange={event => void change({ ...value.preferences, tone: event.target.value as ReminderPreferences['tone'] })}>{REMINDER_TONES.map(tone => <option key={tone.id} value={tone.id}>{tone.label}</option>)}</SelectField>
        <SelectField label="音量" value={String(value.preferences.volume)} disabled={busy} onChange={event => void change({ ...value.preferences, volume: Number(event.target.value) })}><option value="15">轻 · 15%</option><option value="30">适中 · 30%</option><option value="60">清晰 · 60%</option><option value="100">最大 · 100%</option></SelectField>
        <Button variant="outline" disabled={busy} onClick={() => void test()}>试听</Button>
        <p className="fine">查看结果时不响；连续完成只响一次。</p>
      </div>}
      {!value.audioSupported && <p className="fine">此浏览器暂不支持后台提示音。</p>}
      {(value.connectionError || value.audioError) && <p className="settings-info" role="status">{value.connectionError || value.audioError}</p>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
