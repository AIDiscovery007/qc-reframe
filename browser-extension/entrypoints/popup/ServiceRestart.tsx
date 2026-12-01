import { useEffect, useRef, useState } from "react";
import { query, request } from "../../lib/client";
import { pollWhileVisible } from "../../lib/visible-poll";
import { restartService, type RestartTicket, type ServiceHealth } from "../../lib/service-restart";
import StartCommand from "./StartCommand";
import { extensionChannel } from "../../lib/extension-channel";

const { start, stop } = extensionChannel.commands;
// The dev card rebuilds the extension from the checkout, restarts the service and reloads; the release card only restarts.
const rebuild = extensionChannel.rebuildOnRestart;
const action = rebuild ? "重新构建并重启" : "重启本机服务";

export default function ServiceRestart({ connected, busy, onConnected }: { connected: boolean; busy: boolean; onConnected(): void }) {
  const [health, setHealth] = useState<ServiceHealth>();
  const [unreachable, setUnreachable] = useState(false);
  const [phase, setPhase] = useState<"idle" | "requesting" | "waiting" | "reloading" | "done" | "failed">("idle");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const lifetime = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!connected) { if (!pending.current) setHealth(undefined); return; }
    let cancelled = false;
    const stop = pollWhileVisible(async () => {
      if (!pending.current) {
        try { const next = await query<ServiceHealth>("/health"); if (!cancelled && !pending.current) { setHealth(next); setUnreachable(false); } }
        catch { if (!cancelled && !pending.current) { setHealth(undefined); setUnreachable(true); } }
      }
      return 3000;
    });
    return () => { cancelled = true; stop(); };
  }, [connected]);
  const running = phase === "requesting" || phase === "waiting" || phase === "reloading";
  const serviceBusy = busy || !!health?.active || health?.cliBusy || health?.modelBusy;
  const restart = async () => {
    if (pending.current || !connected || serviceBusy || !health?.canRestart) return;
    pending.current = true;
    const signal = lifetime.current!.signal;
    setPhase("requesting"); setError("");
    try {
      const { health: next, reloading } = await restartService({
        request: () => request<RestartTicket>({ type: "alchemy:service-restart" }),
        waiting: () => setPhase("waiting"),
        read: () => query<ServiceHealth>("/health"),
        reload: () => { setPhase("reloading"); return request({ type: "alchemy:extension-reload" }); },
      }, signal);
      setHealth(next); setUnreachable(false); onConnected();
      // A reloading extension closes this page; keep the card busy until then.
      if (!reloading) { setPhase("done"); pending.current = false; }
    } catch (e) {
      pending.current = false;
      if (!signal.aborted) { setError((e as Error).message); setPhase("failed"); }
    }
  };
  const message = phase === "requesting" ? (rebuild ? "正在从本地源码构建扩展…" : "正在准备重启…")
    : phase === "waiting" ? "正在等待本机服务重新连接…"
    : phase === "reloading" ? "本机服务已重启，正在重新加载扩展…"
    : !connected || unreachable ? "本机服务未运行，启动后将自动连接。"
    : !health ? "正在检测本机服务…"
    : phase === "done" ? `本机服务已重启并重新连接（${health.version}）。`
    : !health.managed ? `此服务由终端直接启动。请在原终端按 Ctrl+C 停止，再在插件目录运行 ${start}。`
    : !health.canRestart ? `当前服务尚不支持插件内重启。首次启用需在插件目录运行 ${stop}，再运行 ${start}。`
    : serviceBusy ? "请等待逆向、生图、模型验证或 Agent CLI 操作完成后重启。"
    : rebuild ? "从本地源码重新构建扩展、重启本机服务，完成后扩展自动重新加载；保留项目、图片和配对。"
    : "重新加载本机服务代码，保留项目、图片和配对。";
  return <section className="settings-update-card" aria-label={action} aria-busy={running}>
    <div className="settings-update-top"><strong>本机服务{health?.version ? ` · ${health.version}` : ""}</strong></div>
    <p className="settings-operation-status" role="status">{message}</p>
    {(!connected || unreachable) && !running && <StartCommand />}
    {error && <div className="settings-info settings-error" role="alert">{error}</div>}
    <button className="primary" disabled={running || !connected || !health?.canRestart || serviceBusy} onClick={() => void restart()}>
      {phase === "requesting" ? (rebuild ? "正在构建…" : "正在重启…") : phase === "waiting" ? "等待重新连接…"
        : phase === "reloading" ? "正在重新加载…" : action}
    </button>
  </section>;
}
