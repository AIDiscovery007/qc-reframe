import { useEffect, useState } from "react";
import { PlayIcon } from "lucide-react";
import { request } from "../../../lib/client";
import { reminderPreferences, type ReminderPreferences } from "../../../lib/task-reminders";
import { useMotion } from "../../../lib/use-motion";
import { setMotionPreference, type MotionPreference } from "../../../lib/motion-preference";
import type { ReminderView } from "../TaskReminders";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Chips, Row, Section, Tip } from "./rows";

const volumes = [{ value: "15", label: "轻" }, { value: "30", label: "适中" }, { value: "60", label: "清晰" }, { value: "100", label: "最大" }];
const motions: { value: MotionPreference; label: string }[] = [{ value: "system", label: "跟随系统" }, { value: "reduce", label: "开" }, { value: "full", label: "关" }];
const blocked = (permission: string) => permission === "denied" ? "浏览器已关闭通知权限" : permission !== "granted" ? "此浏览器不支持" : undefined;

/** Reminders and motion; each change saves at once. */
export default function GeneralSettings() {
  const [value, setValue] = useState<ReminderView>();
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const { preference } = useMotion();
  const [savingMotion, setSavingMotion] = useState(false);
  useEffect(() => {
    let stopped = false;
    void request<ReminderView>({ type: "alchemy:reminder-get" }).then(next => { if (!stopped) setValue(next); }, (e: unknown) => { if (!stopped) setError(e instanceof Error ? e.message : String(e)); });
    return () => { stopped = true; };
  }, []);
  const run = async (message: Record<string, unknown>) => {
    setBusy(true); setError("");
    try { setValue(await request<ReminderView>(message)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const preferences = value && reminderPreferences(value.preferences);
  const change = (next: Partial<ReminderPreferences>) => void run({ type: "alchemy:reminder-settings", preferences: { ...preferences, ...next } });
  const changeMotion = async (next: MotionPreference) => {
    setSavingMotion(true); setError("");
    try { await setMotionPreference(next); }
    catch { setError("动效设置保存失败，请重试。"); }
    finally { setSavingMotion(false); }
  };
  const desktopBlocked = value && blocked(value.desktop);
  return <div className="general-settings">
    <Section title="提醒" label="任务提醒">
      {value && preferences && <>
        <Row label="完成提示音" hint={!value.audioSupported ? "此浏览器不支持后台提示音" : undefined}>
          {preferences.sound && <Tip tip="试听"><Button variant="ghost" size="icon-sm" aria-label="试听" disabled={busy} onClick={() => void run({ type: "alchemy:reminder-test" })}><PlayIcon /></Button></Tip>}
          <Switch aria-label="完成提示音" checked={preferences.sound} disabled={busy || !value.audioSupported} onCheckedChange={(sound: boolean) => change({ sound })} />
        </Row>
        {preferences.sound && <Row label="音量"><Chips label="音量" value={String(preferences.volume)} disabled={busy} items={volumes} onChange={volume => change({ volume: Number(volume) })} /></Row>}
        <Row label="桌面提醒" hint={desktopBlocked}>
          <Switch aria-label="桌面提醒" checked={preferences.desktop && !desktopBlocked} disabled={busy || !!desktopBlocked} onCheckedChange={(desktop: boolean) => change({ desktop })} />
        </Row>
        <Row label="未读标记">
          <Switch aria-label="未读标记" checked={preferences.badge} disabled={busy} onCheckedChange={(badge: boolean) => change({ badge })} />
        </Row>
        {(value.connectionError || value.audioError) && <div className="py-2.5 text-xs text-muted-foreground" role="status">{value.connectionError || value.audioError}</div>}
      </>}
      {!value && !error && <p className="py-3 text-sm text-muted-foreground" role="status">正在读取…</p>}
    </Section>
    <Section title="外观">
      <Row label="减少动效"><Chips label="减少动效" value={preference} disabled={savingMotion} items={motions} onChange={next => void changeMotion(next)} /></Row>
    </Section>
    {error && <p className="text-sm text-destructive-foreground" role="alert">{error}</p>}
  </div>;
}
