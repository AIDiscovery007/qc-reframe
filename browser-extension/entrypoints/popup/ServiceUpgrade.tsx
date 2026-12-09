import { useEffect, useRef, useState } from "react";
import { browser } from "wxt/browser";
import { request } from "../../lib/client";
import { pollWhileVisible } from "../../lib/visible-poll";
import { showMotionDialog } from "../../lib/motion-dialog";
import { BellOffIcon, EllipsisIcon, ExternalLinkIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { usePopupPortal } from "./popup-container";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Menu, MenuItem, MenuLinkItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { Switch } from "./ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { Row } from "./settings/rows";
import {
  manualUpgradeText, MANUAL_UPGRADE_GUIDE, upgradeHint, upgradeOutcomeMessage, waitForUpgrade, type UpgradeStatus, type UpgradeTicket,
} from "../../lib/service-upgrade";

type Phase = "idle" | "starting" | "waiting" | "reloading";
const DAY = 24 * 3_600_000;
const extensionVersion = browser.runtime.getManifest().version;
const date = (value: string) => new Date(value).toLocaleString();

/**
 * Checks GitHub for a newer release and upgrades this installation in place; the service decides what is allowed.
 * A service from before in-extension upgrades is not asked; the card says how to update it by hand.
 */
export default function ServiceUpgrade({ connected, serviceVersion, busy, onStatus }: {
  connected: boolean; serviceVersion?: string | null; busy: boolean; onStatus?(status: UpgradeStatus): void;
}) {
  const portal = usePopupPortal();
  const [status, setStatus] = useState<UpgradeStatus>();
  const [loadError, setLoadError] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [target, setTarget] = useState("");
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const lifetime = useRef<AbortController | undefined>(undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const report = useRef(onStatus);
  useEffect(() => { report.current = onStatus; });
  // When the shown status arrived: its last result counts as recent for a day from then.
  const [receivedAt, setReceivedAt] = useState(0);
  const accept = (next: UpgradeStatus) => { setStatus(next); setReceivedAt(Date.now()); setLoadError(""); report.current?.(next); };
  const manual = connected ? manualUpgradeText(serviceVersion) : undefined;

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!connected || manual) { if (!pending.current) setStatus(undefined); return; }
    let cancelled = false;
    const stop = pollWhileVisible(async () => {
      if (!pending.current) {
        try { const next = await request<UpgradeStatus>({ type: "alchemy:upgrade-status" }); if (!cancelled && !pending.current) accept(next); }
        catch (e) { if (!cancelled && !pending.current) { setStatus(undefined); setLoadError((e as Error).message); } }
      }
      return 5000;
    });
    return () => { cancelled = true; stop(); };
  }, [connected, manual]);
  useEffect(() => {
    if (!confirming) return;
    const close = showMotionDialog(dialog.current!);
    cancel.current?.focus({ preventScroll: true });
    return close;
  }, [confirming]);

  const running = phase !== "idle";
  const hint = upgradeHint(extensionVersion, status);
  const latest = status?.latest;
  const check = async () => {
    if (pending.current || checking) return;
    setChecking(true); setError(""); setNotice("");
    try {
      const next = await request<UpgradeStatus>({ type: "alchemy:upgrade-status", check: "manual" });
      accept(next);
      if (!next.checkError) setNotice(next.available && next.latest ? `发现新版本 ${next.latest.version}` : `已是最新正式版本（${next.current}）`);
    } catch (e) { setError((e as Error).message); }
    finally { setChecking(false); }
  };
  const changeSetting = async (setting: { autoCheck: boolean } | { skippedVersion: string }) => {
    setSaving(true); setError(""); setNotice("");
    try {
      accept(await request<UpgradeStatus>({ type: "alchemy:upgrade-settings", ...setting }));
      if ("skippedVersion" in setting) setNotice(`不再提醒 ${setting.skippedVersion}`);
    }
    catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  };
  const reload = async () => {
    try { await request({ type: "alchemy:extension-reload" }); }
    catch (e) { setPhase("idle"); setError((e as Error).message); }
  };
  const upgrade = async () => {
    const version = latest?.version;
    if (pending.current || !version || !status?.canUpgrade) return;
    pending.current = true;
    setConfirming(false);
    const signal = lifetime.current!.signal;
    setTarget(version); setPhase("starting"); setError(""); setNotice("");
    try {
      const ticket = await request<UpgradeTicket>({ type: "alchemy:upgrade-start", version });
      signal.throwIfAborted();
      setPhase("waiting");
      const outcome = await waitForUpgrade(ticket, () => request<UpgradeStatus>({ type: "alchemy:upgrade-status" }), signal);
      accept(outcome.status);
      if (outcome.outcome === "upgraded") {
        setPhase("reloading");
        await reload();
        return;
      }
      setError(upgradeOutcomeMessage(outcome.outcome, outcome.result, version));
      setPhase("idle");
    } catch (e) { if (!signal.aborted) { setError((e as Error).message); setPhase("idle"); } }
    finally { pending.current = false; }
  };

  const skipped = !!latest && status?.skippedVersion === latest.version;
  // Older services cannot record a skip; they send no `remind`.
  const canSkip = !!status?.available && status.remind !== undefined && !skipped;
  const notes = status?.available ? latest?.notes ?? [] : [];
  const last = status?.lastResult;
  const recent = last && receivedAt - Date.parse(last.at) < DAY ? last : undefined;
  const progress = phase === "starting" ? `正在确认 ${target} 并启动升级…`
    : phase === "waiting" ? `正在升级到 ${target}：服务会短暂停止；关闭设置后继续。`
    : phase === "reloading" ? `已升级到 ${target}，正在重新加载扩展…` : "";
  // The one line under the version, only when there is something to do or know beyond the version itself.
  const detail = running || !connected ? ""
    : manual ? manual
    : !status ? loadError
    : hint === "reload" ? `本机服务已是 ${status.current}，扩展仍在运行 ${extensionVersion}。重新加载扩展以完成升级。`
    : status.available && status.reason ? status.reason
    : status.available && skipped ? "已跳过此版本的提醒，仍可随时升级。"
    : status.install === "source" && status.reason ? status.reason : "";
  const version = status?.current ?? serviceVersion ?? "";
  // The dialog comes first: hidden, it adds no hairline to the rows after it.
  return <section className="service-upgrade divide-y divide-border" aria-label="升级 QC-Reframe" aria-busy={running || checking}>
    <dialog ref={dialog} className="result-dialog modal dialog-small" aria-labelledby="upgrade-title" aria-describedby="upgrade-description"
      onCancel={event => { event.stopPropagation(); event.preventDefault(); setConfirming(false); }}
      onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}>
      <div className="modal-head"><h2 id="upgrade-title">升级到 {latest?.version}？</h2>
        <Button variant="ghost" size="icon-sm" aria-label="关闭窗口" onClick={() => setConfirming(false)}><XIcon /></Button></div>
      <div className="dialog-content">
        <p id="upgrade-description">服务将停止 1–2 分钟后自动重启，数据保留；未保存的编辑会丢失，已打开的网页需刷新。新版本无法启动时自动恢复 {status?.current}。</p>
        <div className="dialog-actions">
          <Button variant="outline" ref={cancel} onClick={() => setConfirming(false)}>取消</Button>
          <Button disabled={!status?.canUpgrade || busy} onClick={() => void upgrade()}>开始升级</Button>
        </div>
      </div>
    </dialog>
    <Row label="版本" hint={<span className="upgrade-status" role="status">{progress || (!connected ? "连接后可检查更新" : !status && !manual ? loadError ? "无法读取版本信息" : "正在读取…" : version)}</span>}>
      {hint === "reload" ? <Button size="sm" disabled={running} onClick={() => void reload()}>重新加载扩展</Button> : <>
        {status?.available && latest && <Tooltip>
          <TooltipTrigger render={<span className="inline-flex cursor-default" tabIndex={0} aria-label={`新版本 ${latest.version}${notes.length ? `：${notes.join("；")}` : ""}`} />}>
            <Badge className="bg-brand text-foreground">{latest.version}</Badge>
          </TooltipTrigger>
          {notes.length > 0 && <TooltipPopup portalProps={portal}><ul className="release-notes m-0 list-none p-0 py-0.5 text-xs leading-5">{notes.map(note => <li key={note}>{note}</li>)}</ul></TooltipPopup>}
        </Tooltip>}
        {status?.available && latest && <Button size="sm" aria-label={`升级到 ${latest.version}`} loading={running} disabled={running || busy || !status.canUpgrade} onClick={() => { setError(""); setConfirming(true); }}>升级</Button>}
      </>}
      {status && <Menu>
        <MenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="版本操作" disabled={running} />}><EllipsisIcon /></MenuTrigger>
        <MenuPopup portalProps={portal} align="end">
          <MenuItem disabled={checking} onClick={() => void check()}><RefreshCwIcon />检查更新</MenuItem>
          {latest && status.available && <MenuLinkItem href={latest.url} target="_blank" rel="noreferrer"><ExternalLinkIcon />查看更新说明</MenuLinkItem>}
          {canSkip && <MenuItem disabled={saving} onClick={() => void changeSetting({ skippedVersion: latest!.version })}><BellOffIcon />跳过此版本</MenuItem>}
        </MenuPopup>
      </Menu>}
    </Row>
    {(detail || (manual && !running)) && <p className="upgrade-detail py-2.5 text-xs text-muted-foreground">{detail}
      {manual && !running && <> <a className="text-foreground underline-offset-2 hover:underline" href={MANUAL_UPGRADE_GUIDE} target="_blank" rel="noreferrer">查看升级说明</a></>}</p>}
    {checking && <p className="py-2.5 text-xs text-muted-foreground" role="status">正在检查…</p>}
    {notice && <p className="upgrade-notice py-2.5 text-xs text-muted-foreground" role="status">{notice}</p>}
    {recent?.outcome === "upgraded" && recent.version === status?.current && !running
      && <p className="py-2.5 text-xs text-muted-foreground" role="status">已于 {date(recent.at)} 从 {recent.from ?? "旧版本"} 升级到 {recent.version}；已打开的网页需刷新。</p>}
    {recent && recent.outcome !== "upgraded" && !running && !error
      && <p className="py-2.5 text-sm text-destructive-foreground" role="alert">{upgradeOutcomeMessage(recent.outcome, recent, recent.version)}</p>}
    {(error || status?.checkError) && <p className="py-2.5 text-sm text-destructive-foreground" role="alert">{error || status?.checkError}</p>}
    {status && <Row label="自动检查更新">
      <Switch aria-label="自动检查更新" checked={status.autoCheck} disabled={saving || running} onCheckedChange={(autoCheck: boolean) => void changeSetting({ autoCheck })} />
    </Row>}
  </section>;
}
