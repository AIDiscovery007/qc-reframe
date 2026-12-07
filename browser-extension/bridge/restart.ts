import { spawn, type ChildProcess } from 'node:child_process';
import { open } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { serviceChannel } from '../lib/channel.ts';

// A dev manager first builds the extension (scripts/manage.ts allows it 90 s); a release manager only checks the shipped one.
const HANDSHAKE = 5000, REBUILD_HANDSHAKE = 100_000;

// Prepare a separate manager before closing this process. No client-supplied command or path.
// Resolves to the commit that hands over, and whether the extension was rebuilt and must reload.
export async function prepareRestart({ root, dataDir, port, instanceId, restartId, skillPath, channel: name }: {
  root: string; dataDir: string; port: number; instanceId: string; restartId: string; skillPath: string; channel?: string;
}): Promise<{ commit(): void; rebuilt: boolean }> {
  const channel = serviceChannel(name);
  const log = await open(join(dataDir, 'logs', 'bridge.log'), 'a', 0o600);
  let child: ChildProcess | undefined;
  try {
    child = spawn(process.execPath, [join(root, 'scripts/manage.ts'), 'restart-after', instanceId], {
      cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log.fd, log.fd, 'ipc'],
      env: { ...process.env, ALCHEMY_DATA_DIR: dataDir, ALCHEMY_PORT: String(port), ALCHEMY_RESTART_ID: restartId,
        ALCHEMY_SKILL_PATH: skillPath, ALCHEMY_CHANNEL: channel.name },
    });
    const replies: unknown[] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(channel.rebuildOnRestart ? REBUILD_HANDSHAKE : HANDSHAKE) }),
      once(child, 'exit').then(() => { throw new Error('重启管理进程未能启动'); }),
    ]);
    const message = replies[0];
    if (message === 'build-failed') throw Object.assign(new Error(
      `构建扩展失败，原服务仍在运行。请查看本机服务日志修复后重试；依赖有变化时先运行 ${channel.commands.setup}。`), { code: 'EXTENSION_BUILD' });
    if (message !== 'ready') throw new Error('重启管理进程未就绪');
    const running = child;
    const commit = () => { running.send('restart', error => { if (error) console.error('重启交接失败：', error.message); }); running.unref(); running.channel?.unref(); };
    return { commit, rebuilt: channel.rebuildOnRestart };
  } catch (error) { child?.kill(); throw error; }
  finally { await log.close(); }
}
