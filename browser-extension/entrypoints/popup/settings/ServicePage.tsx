import { TriangleAlertIcon } from "lucide-react";
import { Alert, AlertAction, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Row, Section } from "./rows";

/** Shown above a page that needs the local service while it is not connected. */
export function Offline({ onCheck }: { onCheck(): void }) {
  return <Alert variant="error" className="settings-offline mb-6">
    <TriangleAlertIcon />
    <AlertTitle>本机服务未连接</AlertTitle>
    <AlertAction><Button size="sm" variant="outline" onClick={onCheck}>检查本机服务</Button></AlertAction>
  </Alert>;
}

const folders = [["图片", ".local/images/"], ["项目与任务", ".local/records/"], ["配对与设置", ".local/config/"], ["运行文件", ".local/logs/ · .local/runtime/"]];
export function StorageFacts() {
  return <Section title="本地数据" className="settings-storage mt-7" label="本地数据">
    {folders.map(([label, path]) => <Row key={label} label={label}><code className="font-mono text-xs text-muted-foreground">{path}</code></Row>)}
  </Section>;
}
