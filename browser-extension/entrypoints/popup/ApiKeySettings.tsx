import { useEffect, useRef, useState, type ReactNode } from "react";
import { EllipsisIcon, PlusIcon } from "lucide-react";
import type { ApiChannelView, ApiImageProvider, ApiKeyView, ImageSettings } from "../../lib/types";
import { usePopupPortal } from "./popup-container";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";
import { Select, SelectGroup, SelectGroupLabel, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { Row, Section } from "./settings/rows";
import { Alert, AlertDescription } from "./ui/alert";

const choiceValue = (keyId: string, model: string) => JSON.stringify([keyId, model]);
type Editing = { keyId: string; kind: "rename" | "model" | "remove"; value: string } | null;

/**
 * One API channel: the model it generates with (a model of one key) and its keys. Adding a key reads its model list
 * first (nothing is saved if that fails); every key operation is one bridge write, and choosing a model saves key + model.
 */
export default function ApiKeySettings({ provider, channel, current, disabled, head, aside, problem, onKeys, onSave, onChange }: {
  provider: ApiImageProvider; channel: ApiChannelView; current: boolean; disabled: boolean;
  /** Rows shown above the model row (the channel choice), the title's aside and the page's own error. */
  head: ReactNode; aside: ReactNode; problem: ReactNode;
  onKeys(operation: Record<string, unknown>): Promise<ImageSettings>;
  onSave(settings: Record<string, unknown>): Promise<ImageSettings>;
  onChange(settings: ImageSettings): void;
}) {
  const portal = usePopupPortal();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [editing, setEditing] = useState<Editing>(null);
  // A key operation or save that finishes after the user moved to the other channel must not touch this one's form.
  const [shown, setShown] = useState(provider);
  const epoch = useRef(0);
  if (shown !== provider) {
    setShown(provider); setBusy(""); setError(""); setAdding(false); setLabel(""); setBaseUrl(""); setApiKey(""); setEditing(null);
  }
  useEffect(() => { epoch.current++; }, [provider]);
  const saved = channel.selected ? choiceValue(channel.selected.keyId, channel.selected.model) : "";
  const locked = disabled || !!busy;
  const selectedKey = channel.keys.find(key => key.id === channel.selected?.keyId);
  const stale = !!channel.selected && !selectedKey?.models.some(model => model.id === channel.selected?.model);
  const run = async (name: string, write: () => Promise<ImageSettings>, after?: () => void) => {
    if (busy) return;
    const mine = ++epoch.current;
    setBusy(name); setError("");
    try {
      const value = await write();
      onChange(value);
      if (mine === epoch.current) after?.();
    } catch (e) { if (mine === epoch.current) setError((e as Error).message); }
    finally { if (mine === epoch.current) setBusy(""); }
  };
  const key = (operation: Record<string, unknown>) => onKeys({ provider, ...operation });
  const add = () => run("add", () => key({ action: "add", label: label.trim(), baseUrl: baseUrl.trim() || channel.defaultBaseUrl, apiKey }),
    () => { setLabel(""); setApiKey(""); setBaseUrl(""); setAdding(false); });
  const choose = (choice: string) => {
    const [keyId, model] = JSON.parse(choice) as [string, string];
    void run("save", () => onSave({ provider, keyId, model }));
  };
  const items = [...(stale && channel.selected ? [{ value: saved, label: channel.selected.model }] : []),
    ...channel.keys.flatMap(item => item.models.map(model => ({ value: choiceValue(item.id, model.id), label: model.id })))];
  const modelHint = stale ? `已不在「${selectedKey?.label ?? "已删除的 Key"}」的模型列表中，请重选` : !channel.keys.length ? "先添加 Key" : !current || !channel.selected ? "选择模型后生效" : selectedKey?.label;
  const showForm = adding || !channel.keys.length;
  const finish = () => setEditing(null);
  const keyRow = (item: ApiKeyView) => {
    const edit = editing?.keyId === item.id ? editing : null;
    if (edit?.kind === "rename" || edit?.kind === "model") return <form key={item.id} className="api-key-item flex items-center gap-2 py-2.5" aria-label={item.label}
      onSubmit={event => {
        event.preventDefault();
        const value = edit.value.trim();
        if (!value) return;
        void run(`${edit.kind}:${item.id}`, () => key(edit.kind === "rename" ? { action: "rename", keyId: item.id, label: value } : { action: "add-model", keyId: item.id, model: value }), finish);
      }}>
      <Input autoFocus aria-label={edit.kind === "rename" ? "Key 名称" : `为「${item.label}」添加模型 ID`} placeholder={edit.kind === "rename" ? "名称" : "模型 ID"}
        maxLength={edit.kind === "rename" ? 60 : 256} autoComplete="off" spellCheck={false} value={edit.value} disabled={locked} className="flex-1"
        onChange={event => setEditing({ ...edit, value: event.target.value })} />
      <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={finish}>取消</Button>
      <Button type="submit" size="sm" loading={busy === `${edit.kind}:${item.id}`} disabled={locked || !edit.value.trim()}>{edit.kind === "rename" ? "保存" : "添加"}</Button>
    </form>;
    if (edit?.kind === "remove") return <Row key={item.id} className="api-key-item" label={`删除「${item.label}」？`}
      hint={channel.selected?.keyId === item.id ? "当前选择会被清空，需重新选择模型" : "本机不再保存这个 Key"}>
      <Button variant="ghost" size="sm" disabled={locked} onClick={finish}>取消</Button>
      <Button variant="destructive" size="sm" loading={busy === `remove:${item.id}`} disabled={locked}
        onClick={() => void run(`remove:${item.id}`, () => key({ action: "remove", keyId: item.id }), finish)}>删除</Button>
    </Row>;
    const manual = item.models.filter(model => model.source === "manual");
    return <Row key={item.id} className="api-key-item" label={item.label} hint={busy === `refresh:${item.id}` ? "正在读取…" : <>{item.keyHint} · <Tooltip>
      <TooltipTrigger render={<span className="api-key-models cursor-default hover:text-foreground" tabIndex={0} />}>{item.models.length} 个模型</TooltipTrigger>
      <TooltipPopup portalProps={portal}><ul className="m-0 list-none p-0 py-0.5 font-mono text-xs leading-5">{item.models.length ? item.models.map(model => <li key={model.id}>{model.id}{model.source === "manual" ? "（手动）" : ""}</li>) : <li>未读取目录</li>}</ul></TooltipPopup>
    </Tooltip></>}>
      <Menu>
        <MenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`${item.label} 更多操作`} disabled={locked} />}><EllipsisIcon /></MenuTrigger>
        <MenuPopup portalProps={portal} align="end">
          <MenuItem onClick={() => setEditing({ keyId: item.id, kind: "rename", value: item.label })}>重命名</MenuItem>
          <MenuItem onClick={() => void run(`refresh:${item.id}`, () => key({ action: "refresh", keyId: item.id }))}>重新读取模型</MenuItem>
          <MenuItem onClick={() => setEditing({ keyId: item.id, kind: "model", value: "" })}>手动添加模型</MenuItem>
          {manual.map(model => <MenuItem key={model.id} onClick={() => void run(`remove-model:${item.id}`, () => key({ action: "remove-model", keyId: item.id, model: model.id }))}>移除 {model.id}</MenuItem>)}
          <MenuSeparator />
          <MenuItem variant="destructive" onClick={() => setEditing({ keyId: item.id, kind: "remove", value: "" })}>删除</MenuItem>
        </MenuPopup>
      </Menu>
    </Row>;
  };
  return <div className="api-key-settings">
    <Section title="生图" aside={aside} label="生图渠道" busy={busy === "save"}>
      {head}
      <Row label="模型" hint={<span id="image-api-model-status" role={stale ? "alert" : "status"} className={stale ? "text-destructive-foreground" : undefined}>{modelHint}</span>}>
        <Select value={saved || null} items={items} disabled={locked || !channel.keys.length} onValueChange={(next: string | null) => { if (next && (next !== saved || !current)) choose(next); }}>
          <SelectTrigger aria-label="生图模型" aria-invalid={stale} className="w-52 min-w-0"><SelectValue placeholder={channel.keys.length ? "选择模型" : "暂无可选模型"} /></SelectTrigger>
          <SelectPopup portalProps={portal}>
            {stale && channel.selected && <SelectItem value={saved} disabled>{channel.selected.model}</SelectItem>}
            {channel.keys.filter(item => item.models.length).map(item => <SelectGroup key={item.id}>
              <SelectGroupLabel>{item.label}</SelectGroupLabel>
              {item.models.map(model => <SelectItem key={model.id} value={choiceValue(item.id, model.id)}>{model.id}</SelectItem>)}
            </SelectGroup>)}
          </SelectPopup>
        </Select>
      </Row>
      {problem}
    </Section>
    <Section title="API Key" label={`${provider === "openai" ? "OpenAI" : "Gemini"} API Key`} busy={!!busy && busy !== "save"}
      aside={!showForm && <Button variant="ghost" size="xs" disabled={locked} onClick={() => setAdding(true)}><PlusIcon />添加</Button>}>
      {channel.keys.map(keyRow)}
      {showForm && <form className="api-key-add grid gap-2 py-3" aria-label="添加 API Key" onSubmit={event => { event.preventDefault(); if (label.trim() && apiKey) void add(); }}>
        <div className="flex gap-2">
          <Input aria-label="名称" placeholder="名称" required maxLength={60} autoComplete="off" value={label} disabled={locked} className="w-32" onChange={event => setLabel(event.target.value)} />
          <Input aria-label="地址" placeholder="地址（可选）" type="url" maxLength={2000} autoComplete="off" spellCheck={false} value={baseUrl} disabled={locked} className="flex-1" onChange={event => setBaseUrl(event.target.value)} />
        </div>
        <Input aria-label="Key" placeholder="Key" type="password" required maxLength={4096} autoComplete="off" spellCheck={false} value={apiKey} disabled={locked} onChange={event => setApiKey(event.target.value)} />
        <div className="flex justify-end gap-2">
          {channel.keys.length > 0 && <Button type="button" variant="ghost" size="sm" disabled={locked} onClick={() => setAdding(false)}>取消</Button>}
          <Button type="submit" size="sm" loading={busy === "add"} disabled={locked || !label.trim() || !apiKey}>添加</Button>
        </div>
      </form>}
      {error && <div className="py-2.5"><Alert variant="error" role="alert"><AlertDescription>{error}</AlertDescription></Alert></div>}
    </Section>
  </div>;
}
