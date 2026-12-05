// Ports for local services that tests start through scripts/manage.ts.
//
// Test files run in parallel, and their fake servers listen(0), which takes a port from the OS ephemeral
// range. A port picked by listen(0) and then freed can be taken by such a server before the service binds
// it, or between `stop` and `start`; the manager then rightly refuses the unknown process on its port.
// These ports lie below every default ephemeral range (Linux 32768+, macOS and Windows 49152+), so
// listen(0) never takes them. A test process claims a port by listening on its guard port
// (port + SPAN) until it exits, so parallel test files never share a service port either.
import { createServer } from "node:net";
import { once } from "node:events";
import { readFile } from "node:fs/promises";

const FIRST = 20000;
const SPAN = 1000;
const claimed = new Set();

async function ephemeralFloor() {
  const range = await readFile("/proc/sys/net/ipv4/ip_local_port_range", "utf8").catch(() => null);
  return range ? Number(range.trim().split(/\s+/)[0]) : 49152;
}

async function hold(port) {
  const server = createServer();
  server.listen(port, "127.0.0.1");
  try {
    await once(server, "listening");
    return server;
  } catch (error) {
    if (error.code === "EADDRINUSE") return null;
    throw error;
  }
}

export async function servicePort() {
  const floor = await ephemeralFloor();
  if (floor <= FIRST + 2 * SPAN) throw new Error(`测试服务端口 ${FIRST}–${FIRST + 2 * SPAN - 1} 落在系统临时端口范围（从 ${floor} 起）内`);
  for (let port = FIRST; port < FIRST + SPAN; port++) {
    if (claimed.has(port)) continue;
    const guard = await hold(port + SPAN);
    if (!guard) continue;
    const probe = await hold(port);
    if (!probe) { guard.close(); continue; }
    await new Promise(done => probe.close(done));
    guard.unref();
    claimed.add(port);
    return port;
  }
  throw new Error(`测试服务端口 ${FIRST}–${FIRST + SPAN - 1} 已全部占用`);
}
