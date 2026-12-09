import type { ImageSettings } from "../../lib/types";
import { RecoveryContext } from "./RecoveryAction";
import type { SettingsTarget } from "../../lib/recovery";
import type { UpgradeStatus } from "../../lib/service-upgrade";
import { showMotionDialog } from "../../lib/motion-dialog";
import { useEffect, useRef, useState } from "react";
import { PopupContainer } from "./popup-container";
import { TriangleAlertIcon, XIcon } from "lucide-react";
import AgentSettings from "./settings/AgentSettings";
import GeneralSettings from "./settings/GeneralSettings";
import ServicePage, { Offline } from "./settings/ServicePage";
import ImageGenerationSettings from "./ImageGenerationSettings";
import PluginInstructionsSettings from "./PluginInstructionsSettings";
import { Button } from "./ui/button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "./ui/tabs";
import { TooltipProvider } from "./ui/tooltip";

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
  const [upgradable, setUpgradable] = useState(false);
  const cli = target?.section === "cli";
  const page = pageOf(target?.section);
  const setPage = (section: Page) => open({ section });
  const serviceBusy = busy || cliBusy;

  useEffect(() => {
    const close = showMotionDialog(dialog.current!);
    // The modal focuses its first tab; keyboard users start on the page that opened instead.
    dialog.current!.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
    return close;
  }, []);

  return <RecoveryContext.Provider value={open}><PopupContainer.Provider value={popups}><TooltipProvider><dialog ref={element => { dialog.current = element; setPopups(element); }} className="settings-center" aria-labelledby="settings-center-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
    <Tabs value={page} onValueChange={(value: Page) => setPage(value)} orientation="vertical" className="size-full gap-0 overflow-hidden max-sm:data-[orientation=vertical]:flex-col">
      <nav className="settings-center-nav flex w-48 shrink-0 flex-col bg-panel p-3 max-sm:w-full max-sm:flex-row max-sm:items-center max-sm:p-2 max-sm:pe-12" aria-label="设置分类">
        <h2 id="settings-center-title" className="m-0 flex h-10 items-center justify-between px-2 font-normal text-xl leading-6 max-sm:sr-only">设置</h2>
        <TabsList className="mt-2 w-full bg-transparent p-0 max-sm:mt-0 max-sm:data-[orientation=vertical]:flex-row max-sm:overflow-x-auto">
          {Object.entries(pages).map(([key, label]) => <TabsTab key={key} value={key} className="h-9 justify-start gap-2 px-3 text-sm max-sm:data-[orientation=vertical]:w-auto">
            {label}
            {key === "connection" && (!connected ? <TriangleAlertIcon className="ms-auto size-3.5 text-destructive" role="img" aria-label="本机服务未连接" />
              : upgradable && <span className="ms-auto size-1.5 rounded-full bg-brand ring-1 ring-black/10" role="img" aria-label="有新版本" />)}
          </TabsTab>)}
        </TabsList>
      </nav>
      <div className="settings-center-content relative min-w-0 flex-1 overflow-y-auto overscroll-contain">
        <Button variant="ghost" size="icon-sm" aria-label="关闭设置" className="absolute end-3 top-3 z-10" onClick={onClose}><XIcon /></Button>
        <div className="px-8 pb-8 pt-14 max-sm:px-5 max-sm:pt-4">
          {!connected && page !== "general" && <Offline onShow={page === "connection" ? undefined : () => setPage("connection")} />}
          <TabsPanel value="models">{connected && <section aria-label="模型设置"><AgentSettings onSelected={() => setPage("models")} manageCli={cli} cliAgent={cli ? target?.agent : undefined} serviceBusy={serviceBusy} /></section>}</TabsPanel>
          <TabsPanel value="generation">{connected && <ImageGenerationSettings onSave={onSaveImageSettings} onKeys={onImageKeys} settingsRevision={imageSettingsRevision} />}</TabsPanel>
          <TabsPanel value="instructions">{connected && <PluginInstructionsSettings />}</TabsPanel>
          <TabsPanel value="general"><GeneralSettings /></TabsPanel>
          {/* Kept mounted: the service page keeps reading the upgrade status that marks its tab. */}
          <TabsPanel value="connection" keepMounted>
            <ServicePage connected={connected} serviceVersion={serviceVersion} busy={serviceBusy} onConnected={onConnected}
              onUpgradeStatus={status => { setUpgradable(status.available); onUpgradeStatus?.(status); }} />
          </TabsPanel>
        </div>
      </div>
    </Tabs>
  </dialog></TooltipProvider></PopupContainer.Provider></RecoveryContext.Provider>;
}
