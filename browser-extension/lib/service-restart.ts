import { extensionChannel } from "./extension-channel";

export type ServiceHealth = {
  service: string; version: string; ready: boolean; managed?: boolean; canRestart?: boolean;
  instanceId?: string; restartId?: string; active?: number; cliBusy?: boolean; modelBusy?: boolean;
};
// extensionRebuilt: the dev service built the extension from the checkout before handing over, so it must reload.
export type RestartTicket = { previousInstanceId: string; restartId: string; extensionRebuilt?: boolean };
export type RestartIO = {
  request(): Promise<RestartTicket>; waiting(): void; read(): Promise<ServiceHealth>; reload(): Promise<unknown>;
};

/** Restart the service, wait for the replacement it named, then reload a rebuilt extension; never reload before that. */
export async function restartService(io: RestartIO, signal: AbortSignal, timeout?: number, pause?: () => Promise<void>) {
  const ticket = await io.request();
  signal.throwIfAborted();
  io.waiting();
  const health = await waitForServiceRestart(ticket, io.read, signal, timeout, pause);
  if (!ticket.extensionRebuilt) return { health, reloading: false };
  signal.throwIfAborted();
  try { await io.reload(); }
  catch { throw new Error(`本机服务已重启（${health.version}），但扩展未能重新加载。请在扩展管理页重新加载 ${extensionChannel.shortName}，再刷新已打开的网页。`); }
  return { health, reloading: true };
}

export async function waitForServiceRestart(ticket: RestartTicket, read: () => Promise<ServiceHealth>, signal: AbortSignal,
  timeout = 45_000, pause = () => new Promise<void>(resolve => setTimeout(resolve, 750))) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      const health = await read();
      signal.throwIfAborted();
      if (health.service === "qc-alchemy" && health.ready && health.instanceId && health.instanceId !== ticket.previousInstanceId
        && health.restartId === ticket.restartId) return health;
    } catch { signal.throwIfAborted(); }
    await pause();
  }
  const { status, start } = extensionChannel.commands;
  throw new Error(`未能确认新服务已启动。请在插件目录运行 ${status}；若已停止，运行 ${start}，并查看 .local/logs/bridge.log。`);
}
