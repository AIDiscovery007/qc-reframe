import { useEffect, useRef, useState } from "react";
import { browser } from "wxt/browser";
import { request } from "../../lib/client";
import { pollWhileVisible } from "../../lib/visible-poll";
import { showMotionDialog } from "../../lib/motion-dialog";
import Icon from "./Icon";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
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
      if (!next.checkError) setNotice(next.available && next.latest ? `发现新版本 ${next.latest.version}。` : `已是最新正式版本（${next.current}）。`);
    } catch (e) { setError((e as Error).message); }
    finally { setChecking(false); }
  };
  const changeSetting = async (setting: { autoCheck: boolean } | { skippedVersion: string }) => {
    setSaving(true); setError(""); setNotice("");
    try {
      accept(await request<UpgradeStatus>({ type: "alchemy:upgrade-settings", ...setting }));
      if ("skippedVersion" in setting) setNotice(`不再提醒 ${setting.skippedVersion}，仍可随时在这里升级。`);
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
  const message = phase === "starting" ? `正在确认 ${target} 并启动升级…`
    : phase === "waiting" ? `正在升级到 ${target}：服务会短暂停止；关闭设置后继续。`
    : phase === "reloading" ? `已升级到 ${target}，正在重新加载扩展…`
    : !connected ? "连接服务后可检查更新。"
    : manual ? manual
    : !status ? loadError || "正在读取版本信息…"
    : hint === "reload" ? `本机服务已是 ${status.current}，扩展仍在运行 ${extensionVersion}。重新加载扩展以完成升级。`
    : status.available && status.reason ? status.reason
    : status.available && skipped ? `${latest.title} 已发布。已跳过此版本的提醒，仍可随时升级。`
    : status.available ? `${latest!.title} 已发布。升级会短暂停止本机服务，保留项目、图片、配对与设置。`
    : status.install === "source" && status.reason ? status.reason
    : status.checkedAt ? `已是最新正式版本。最近检查：${date(status.checkedAt)}。`
    : "尚未检查更新。";
  return <section className="settings-update-card" aria-label="升级 QC-Reframe" aria-busy={running || checking}>
    <div className="settings-update-top"><strong>QC-Reframe 版本</strong>{status?.available && <Badge size="lg" className="bg-(--brand) text-foreground">新版本</Badge>}</div>
    {status && <div className="settings-version-pair">{status.available && latest ? <><span>{status.current}</span><span>→</span><strong>{latest.version}</strong></> : <strong>{status.current}</strong>}</div>}
    <p className="settings-operation-status" role="status">{message}</p>
    {manual && !running && <div className="settings-cli-actions"><a className="inline-link" href={MANUAL_UPGRADE_GUIDE} target="_blank" rel="noreferrer">查看升级说明</a></div>}
    {notes.length > 0 && <div className="settings-release-notes"><strong>更新内容</strong><ul>{notes.map(note => <li key={note}>{note}</li>)}</ul></div>}
    {status && <div className="settings-cli-actions">
      {hint === "reload" ? <Button disabled={running} onClick={() => void reload()}>重新加载扩展</Button>
        : status.available && <Button disabled={running || busy || !status.canUpgrade} onClick={() => { setError(""); setConfirming(true); }}>
          {running ? "正在升级…" : `升级到 ${latest!.version}`}</Button>}
      <Button variant="outline" className="secondary-action" disabled={running || checking} onClick={() => void check()}>{checking ? "正在检查…" : "检查更新"}</Button>
      {latest && status.available && <a className="inline-link" href={latest.url} target="_blank" rel="noreferrer">查看更新说明</a>}
      {canSkip && <Button variant="ghost" size="xs" disabled={running || saving} onClick={() => void changeSetting({ skippedVersion: latest!.version })}>跳过此版本</Button>}
    </div>}
    {notice && <p className="fine" role="status">{notice}</p>}
    {recent?.outcome === "upgraded" && recent.version === status?.current && !running
      && <p className="fine" role="status">已于 {date(recent.at)} 从 {recent.from ?? "旧版本"} 升级到 {recent.version}；已打开的网页需刷新。</p>}
    {recent && recent.outcome !== "upgraded" && !running && !error
      && <div className="settings-info settings-error" role="alert">{upgradeOutcomeMessage(recent.outcome, recent, recent.version)}</div>}
    {(error || status?.checkError) && <div className="settings-info settings-error" role="alert">{error || status?.checkError}</div>}
    {status && <label className="settings-row reminder-switch"><span>自动检查并提醒新版本</span>
      <input type="checkbox" role="switch" checked={status.autoCheck} disabled={saving || running} onChange={event => void changeSetting({ autoCheck: event.target.checked })} /></label>}
    {status && <p className="fine">每小时检查一次 GitHub 正式版本；不发送项目、图片或配对信息。</p>}
    <dialog ref={dialog} className="result-dialog modal dialog-small" aria-labelledby="upgrade-title" aria-describedby="upgrade-description"
      onCancel={event => { event.stopPropagation(); event.preventDefault(); setConfirming(false); }}
      onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}>
      <div className="modal-head"><h2 id="upgrade-title">升级到 {latest?.version}？</h2>
        <Button variant="ghost" size="icon-sm" aria-label="关闭窗口" onClick={() => setConfirming(false)}><Icon name="close" /></Button></div>
      <div className="dialog-content">
        <p id="upgrade-description">服务将停止 1–2 分钟后自动重启，数据保留；未保存的编辑会丢失，已打开的网页需刷新。新版本无法启动时自动恢复 {status?.current}。</p>
        <div className="dialog-actions">
          <Button variant="outline" ref={cancel} onClick={() => setConfirming(false)}>取消</Button>
          <Button disabled={!status?.canUpgrade || busy} onClick={() => void upgrade()}>开始升级</Button>
        </div>
      </div>
    </dialog>
  </section>;
}
