import { useEffect, useRef, useState } from "react";
import { query, request } from "../../lib/client";
import { pollWhileVisible } from "../../lib/visible-poll";
import { restartService, type RestartTicket, type ServiceHealth } from "../../lib/service-restart";
import StartCommand from "./StartCommand";
import { extensionChannel } from "../../lib/extension-channel";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Row } from "./settings/rows";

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
  const offline = !connected || unreachable;
  const address = `127.0.0.1:${extensionChannel.port}`;
  const progress = phase === "requesting" ? (rebuild ? "正在从本地源码构建扩展…" : "正在准备重启…")
    : phase === "waiting" ? "等待重新连接…" : phase === "reloading" ? "已重启，正在重新加载…" : "";
  // Why the button cannot restart this service now; nothing when it can.
  const blocker = offline || !health || running ? ""
    : !health.managed ? `此服务由终端直接启动。请在原终端按 Ctrl+C 停止，再在插件目录运行 ${start}。`
    : !health.canRestart ? `当前服务尚不支持插件内重启。首次启用需在插件目录运行 ${stop}，再运行 ${start}。`
    : serviceBusy ? "当前任务完成后可重启。" : "";
  return <div className="service-restart divide-y divide-border" aria-label={action} role="group" aria-busy={running}>
    <Row label="状态" hint={<span role="status">{progress || (phase === "done" && health ? `已重启 · ${health.version}` : offline ? `${address} 无响应` : address)}</span>}>
      {offline ? <Badge variant="error">未连接</Badge> : <Badge variant="success">已连接</Badge>}
      <Button variant="outline" size="sm" aria-label={action} loading={running} disabled={running || !connected || !health?.canRestart || serviceBusy} onClick={() => void restart()}>{rebuild ? "重建" : "重启"}</Button>
    </Row>
    {offline && !running && <div className="py-2.5 text-xs text-muted-foreground"><StartCommand /></div>}
    {blocker && <p className="py-2.5 text-xs text-muted-foreground">{blocker}</p>}
    {error && <p className="py-2.5 text-sm text-destructive-foreground" role="alert">{error}</p>}
  </div>;
}
