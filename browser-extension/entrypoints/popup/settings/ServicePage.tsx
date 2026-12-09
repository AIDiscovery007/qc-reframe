import { TriangleAlertIcon } from "lucide-react";
import type { UpgradeStatus } from "../../../lib/service-upgrade";
import ServiceRestart from "../ServiceRestart";
import ServiceUpgrade from "../ServiceUpgrade";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Row, Section } from "./rows";

/** Shown above a page that needs the local service while it is not connected; the service reconnects by itself once started. */
export function Offline({ onShow }: { onShow?(): void }) {
  return <Alert variant="error" className="settings-offline mb-6">
    <TriangleAlertIcon />
    <AlertTitle>本机服务未连接</AlertTitle>
    <AlertDescription>设置会在连接后读取</AlertDescription>
    {onShow && <AlertAction><Button size="sm" variant="outline" onClick={onShow}>查看服务</Button></AlertAction>}
  </Alert>;
}

const folders = [["图片", ".local/images/"], ["项目与任务", ".local/records/"], ["配对与设置", ".local/config/"], ["运行文件", ".local/logs/ · .local/runtime/"]];

export default function ServicePage({ connected, serviceVersion, busy, onConnected, onUpgradeStatus }: {
  connected: boolean; serviceVersion?: string | null; busy: boolean; onConnected(): void; onUpgradeStatus(status: UpgradeStatus): void;
}) {
  return <>
    <Section title="本机服务" label="本机服务">
      <ServiceRestart connected={connected} busy={busy} onConnected={onConnected} />
      <ServiceUpgrade connected={connected} serviceVersion={serviceVersion} busy={busy} onStatus={onUpgradeStatus} />
    </Section>
    <Section title="本地数据" className="settings-storage" label="本地数据">
      {folders.map(([label, path]) => <Row key={label} label={label}><span className="font-mono text-xs text-muted-foreground">{path}</span></Row>)}
    </Section>
  </>;
}
