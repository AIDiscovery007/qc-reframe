import type { ImageSettings } from "../../lib/types";
import { RecoveryContext } from "./RecoveryAction";
import type { SettingsTarget } from "../../lib/recovery";
import ServiceRestart from "./ServiceRestart";
import ServiceUpgrade from "./ServiceUpgrade";
import type { UpgradeStatus } from "../../lib/service-upgrade";
import { ReminderSettings } from "./TaskReminders";
import { showMotionDialog } from "../../lib/motion-dialog";
import { useEffect, useRef, useState } from "react";
import AgentSettings from "./AgentSettings";
import ImageGenerationSettings from "./ImageGenerationSettings";
import PluginInstructionsSettings from "./PluginInstructionsSettings";
import SelectField from "./SelectField";
import InlineHelp from "./InlineHelp";
import { useMotion } from "../../lib/use-motion";
import { setMotionPreference, type MotionPreference } from "../../lib/motion-preference";
import Icon from "./Icon";
import { Button } from "./ui/button";

const sections: Record<Exclude<SettingsTarget["section"], "cli">, string> = { reminders: "任务提醒", appearance: "界面与动效", models: "插件模型", instructions: "插件指令", generation: "生图渠道", connection: "本机连接", storage: "本地数据" };
/** A settings page; "cli" is the plugin models page focused on an Agent's CLI management, the selected Agent's without `agent`. */
export type { SettingsTarget };

export default function SettingsCenter({ target, onTargetChange: open, connected, serviceVersion, serviceBusy: busy, cliBusy, onClose, onConnected, onUpgradeStatus, onSaveImageSettings, onImageKeys, imageSettingsRevision }: {
  target?: SettingsTarget;
  onTargetChange(target: SettingsTarget): void;
  connected: boolean;
  serviceVersion?: string | null;
  serviceBusy: boolean;
  /** Any Agent's CLI is being installed, updated or checked. */
  cliBusy: boolean;
  onClose(): void;
  onConnected(): void;
  onUpgradeStatus?(status: UpgradeStatus): void;
  imageSettingsRevision: number;
  onSaveImageSettings(settings: Record<string, unknown>): Promise<ImageSettings>;
  onImageKeys(operation: Record<string, unknown>): Promise<ImageSettings>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { preference, reduced } = useMotion();
  const [savingMotion, setSavingMotion] = useState(false);
  const [motionError, setMotionError] = useState("");
  const changeMotion = async (value: MotionPreference) => {
    setSavingMotion(true);
    setMotionError("");
    try { await setMotionPreference(value); }
    catch { setMotionError("动效设置保存失败，请重试。"); }
    finally { setSavingMotion(false); }
  };
  const cli = target?.section === "cli";
  const section = cli ? "models" : target?.section || "models";
  const setSection = (section: keyof typeof sections) => open({ section });
  const serviceBusy = busy || cliBusy;

  useEffect(() => {
    return showMotionDialog(dialog.current!);
  }, []);

  return <RecoveryContext.Provider value={open}><dialog ref={dialog} className="settings-center" aria-labelledby="settings-center-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
    <div className="settings-center-body">
      <Button variant="ghost" size="icon-sm" className="settings-close absolute" aria-label="关闭设置" onClick={onClose}><Icon name="close" /></Button>
      <nav className="settings-center-nav" aria-label="设置分类">
        <h2 id="settings-center-title">设置中心</h2>
        {Object.entries(sections).map(([key, label]) => <button key={key} aria-current={section === key ? "page" : undefined} onClick={() => setSection(key as keyof typeof sections)}>{label}</button>)}
      </nav>
      <div className="settings-center-content">
        {section === "reminders" && <ReminderSettings />}
        {section === "appearance" && <section aria-labelledby="appearance-title">
          <h3 id="appearance-title">界面与动效</h3>
          <SelectField label="减少动态效果" value={preference} disabled={savingMotion} onChange={event => void changeMotion(event.target.value as MotionPreference)}>
            <option value="system">跟随系统</option>
            <option value="reduce">开启</option>
            <option value="full">关闭</option>
          </SelectField>
          <InlineHelp label="动效说明">开启后动效改为静态；自动保存，同时作用于网页浮层。</InlineHelp>
          <p className="fine" role="status">{savingMotion ? "正在保存…" : preference === "system" ? `当前：${reduced ? "减少动态效果" : "完整动效"}` : ""}</p>
          {motionError && <div className="settings-info settings-error" role="alert">{motionError}</div>}
        </section>}
        {section === "models" && <section aria-label="模型设置">{connected ? <AgentSettings onSelected={() => setSection("models")} manageCli={cli} cliAgent={cli ? target?.agent : undefined} serviceBusy={serviceBusy} /> : <><h3>选择创作模型</h3><div className="settings-info">本机服务未连接。</div><Button onClick={() => setSection("connection")}>检查本机服务</Button></>}</section>}
        {section === "instructions" && (connected ? <PluginInstructionsSettings /> : <section><h3>插件指令</h3><p className="settings-info">本机服务未连接。</p><Button onClick={() => setSection("connection")}>检查本机服务</Button></section>)}
        {section === "generation" && (connected ? <ImageGenerationSettings onSave={onSaveImageSettings} onKeys={onImageKeys} settingsRevision={imageSettingsRevision} /> : <section><h3>生图渠道</h3><p className="settings-info">本机服务未连接。</p><Button onClick={() => setSection("connection")}>检查本机服务</Button></section>)}
        <div hidden={section !== "connection"}><ServiceRestart connected={connected} busy={serviceBusy} onConnected={onConnected} /><ServiceUpgrade connected={connected} serviceVersion={serviceVersion} busy={serviceBusy} onStatus={onUpgradeStatus} /></div>
        {section === "storage" && <section aria-labelledby="storage-title">
          <h3 id="storage-title">本地数据</h3>
          <dl className="settings-facts"><div><dt>图片</dt><dd><code>.local/images/</code></dd></div><div><dt>项目与任务</dt><dd><code>.local/records/</code></dd></div><div><dt>配对与设置</dt><dd><code>.local/config/</code></dd></div><div><dt>运行文件</dt><dd><code>.local/logs/ · .local/runtime/</code></dd></div></dl>
        </section>}
      </div>
    </div>
  </dialog></RecoveryContext.Provider>;
}
