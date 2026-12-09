import { usePopupPortal } from "../popup-container";
import { useEffect, useState } from "react";
import { PlayIcon } from "lucide-react";
import { request } from "../../../lib/client";
import { REMINDER_TONES, type ReminderPreferences } from "../../../lib/task-reminders";
import { useMotion } from "../../../lib/use-motion";
import { setMotionPreference, type MotionPreference } from "../../../lib/motion-preference";
import type { ReminderView } from "../TaskReminders";
import SelectField from "../SelectField";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Chips, Row, Section, Tip } from "./rows";

const volumes = [{ value: "15", label: "轻" }, { value: "30", label: "适中" }, { value: "60", label: "清晰" }, { value: "100", label: "最大" }];
const desktop = (value: string) => value === "granted" ? "已允许" : value === "denied" ? "系统已关闭" : "此浏览器不支持";

/** Reminders and motion; each change saves at once. */
export default function GeneralSettings() {
  const portal = usePopupPortal();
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
  const change = (preferences: ReminderPreferences) => void run({ type: "alchemy:reminder-settings", preferences });
  const changeMotion = async (next: MotionPreference) => {
    setSavingMotion(true); setError("");
    try { await setMotionPreference(next); }
    catch { setError("动效设置保存失败，请重试。"); }
    finally { setSavingMotion(false); }
  };
  const preferences = value?.preferences;
  return <div className="general-settings">
    <Section title="提醒" label="任务提醒">
      {value && preferences && <>
        <Row label="完成提示音" hint={!value.audioSupported ? "此浏览器不支持后台提示音" : undefined}>
          {preferences.sound && <Tip tip="试听"><Button variant="ghost" size="icon-sm" aria-label="试听" disabled={busy} onClick={() => void run({ type: "alchemy:reminder-test" })}><PlayIcon /></Button></Tip>}
          <Switch aria-label="完成提示音" checked={preferences.sound} disabled={busy || !value.audioSupported} onCheckedChange={(sound: boolean) => change({ ...preferences, sound })} />
        </Row>
        {preferences.sound && <>
          <Row label="提示音">
            <Select value={preferences.tone} disabled={busy} items={REMINDER_TONES.map(tone => ({ value: tone.id, label: tone.label }))}
              onValueChange={(tone: string | null) => { if (tone) change({ ...preferences, tone: tone as ReminderPreferences["tone"] }); }}>
              <SelectTrigger aria-label="提示音" size="sm" className="w-32 min-w-0"><SelectValue /></SelectTrigger>
              <SelectPopup portalProps={portal}>{REMINDER_TONES.map(tone => <SelectItem key={tone.id} value={tone.id}>{tone.label}</SelectItem>)}</SelectPopup>
            </Select>
          </Row>
          <Row label="音量"><Chips label="音量" value={String(preferences.volume)} disabled={busy} items={volumes} onChange={volume => change({ ...preferences, volume: Number(volume) })} /></Row>
        </>}
        <Row label="桌面提醒"><span className="text-sm text-muted-foreground">{desktop(value.desktop)}</span></Row>
        {(value.connectionError || value.audioError) && <div className="py-2.5 text-xs text-muted-foreground" role="status">{value.connectionError || value.audioError}</div>}
      </>}
      {!value && !error && <p className="py-3 text-sm text-muted-foreground" role="status">正在读取…</p>}
    </Section>
    <Section title="外观">
      <Row label="减少动态效果">
        <SelectField label="减少动态效果" className="settings-row-select" aria-label="减少动态效果" value={preference} disabled={savingMotion}
          onChange={event => void changeMotion(event.target.value as MotionPreference)}>
          <option value="system">跟随系统</option>
          <option value="reduce">开启</option>
          <option value="full">关闭</option>
        </SelectField>
      </Row>
    </Section>
    {error && <p className="text-sm text-destructive-foreground" role="alert">{error}</p>}
  </div>;
}
