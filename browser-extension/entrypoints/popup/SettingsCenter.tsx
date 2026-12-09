import type { ImageSettings } from "../../lib/types";
import { RecoveryContext } from "./RecoveryAction";
import type { SettingsTarget } from "../../lib/recovery";
import ServiceRestart from "./ServiceRestart";
import ServiceUpgrade from "./ServiceUpgrade";
import type { UpgradeStatus } from "../../lib/service-upgrade";
import { showMotionDialog } from "../../lib/motion-dialog";
import { useEffect, useRef, useState } from "react";
import { PopupContainer } from "./popup-container";
import { TriangleAlertIcon } from "lucide-react";
import AgentSettings from "./settings/AgentSettings";
import GeneralSettings from "./settings/GeneralSettings";
import { Offline, StorageFacts } from "./settings/ServicePage";
import ImageGenerationSettings from "./ImageGenerationSettings";
import PluginInstructionsSettings from "./PluginInstructionsSettings";
import Icon from "./Icon";
import { Button } from "./ui/button";

const pages = { models: "模型", generation: "生图", instructions: "指令", general: "通用", connection: "服务" } as const;
type Page = keyof typeof pages;
/** Older targets name a part of a page: reminders and appearance are on 通用, local data on 服务, an Agent's CLI on 模型. */
const pageOf = (section?: SettingsTarget["section"]): Page => section === "cli" || !section ? "models"
  : section === "reminders" || section === "appearance" ? "general" : section === "storage" ? "connection" : section;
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
  // Menus, selects and tooltips portal into the dialog: a modal dialog is in the top layer, above anything portalled to the body.
  const [popups, setPopups] = useState<HTMLDialogElement | null>(null);
  const cli = target?.section === "cli";
  const page = pageOf(target?.section);
  const setPage = (section: Page) => open({ section });
  const serviceBusy = busy || cliBusy;

  useEffect(() => {
    return showMotionDialog(dialog.current!);
  }, []);

  return <RecoveryContext.Provider value={open}><PopupContainer.Provider value={popups}><dialog ref={element => { dialog.current = element; setPopups(element); }} className="settings-center" aria-labelledby="settings-center-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
    <div className="settings-center-body">
      <Button variant="ghost" size="icon-sm" className="settings-close absolute" aria-label="关闭设置" onClick={onClose}><Icon name="close" /></Button>
      <nav className="settings-center-nav" aria-label="设置分类">
        <h2 id="settings-center-title">设置</h2>
        {Object.entries(pages).map(([key, label]) => <button key={key} aria-current={page === key ? "page" : undefined} onClick={() => setPage(key as Page)}>
          {label}{key === "connection" && !connected && <TriangleAlertIcon className="settings-nav-alert" role="img" aria-label="本机服务未连接" />}
        </button>)}
      </nav>
      <div className="settings-center-content">
        {!connected && page !== "connection" && page !== "general" && <Offline onCheck={() => setPage("connection")} />}
        {page === "general" && <GeneralSettings />}
        {page === "models" && connected && <section aria-label="模型设置"><AgentSettings onSelected={() => setPage("models")} manageCli={cli} cliAgent={cli ? target?.agent : undefined} serviceBusy={serviceBusy} /></section>}
        {page === "instructions" && connected && <PluginInstructionsSettings />}
        {page === "generation" && connected && <ImageGenerationSettings onSave={onSaveImageSettings} onKeys={onImageKeys} settingsRevision={imageSettingsRevision} />}
        <div hidden={page !== "connection"}>
          <ServiceRestart connected={connected} busy={serviceBusy} onConnected={onConnected} />
          <ServiceUpgrade connected={connected} serviceVersion={serviceVersion} busy={serviceBusy} onStatus={onUpgradeStatus} />
          <StorageFacts />
        </div>
      </div>
    </div>
  </dialog></PopupContainer.Provider></RecoveryContext.Provider>;
}
