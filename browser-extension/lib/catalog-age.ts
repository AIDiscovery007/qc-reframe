/** How long ago the service read an Agent's model list; older services send no time, so nothing is shown. */
export function catalogReadHint(readAt: string | undefined, now = Date.now()): string | undefined {
  const at = readAt ? Date.parse(readAt) : NaN;
  if (Number.isNaN(at)) return undefined;
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "刚刚读取";
  if (minutes < 60) return `${minutes} 分钟前读取`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} 小时前读取` : `${Math.floor(hours / 24)} 天前读取`;
}
