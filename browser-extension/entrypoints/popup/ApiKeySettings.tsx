import { useEffect, useRef, useState } from "react";
import SelectField from "./SelectField";
import type { ApiChannelView, ApiImageProvider, ImageSettings } from "../../lib/types";

const names: Record<ApiImageProvider, string> = { openai: "OpenAI 兼容", gemini: "Gemini" };
const help: Record<ApiImageProvider, string> = {
  openai: "需要支持 Images generations / edits 的接口。带参考图时使用 edits；仅提供聊天接口的服务不适用。",
  gemini: "需要支持 generateContent 图片输出的 Gemini 模型。",
};
const choiceValue = (keyId: string, model: string) => JSON.stringify([keyId, model]);
const checkedTime = (value: string | null) => value ? new Date(value).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

/**
 * One API channel's keys and the model it generates with. Adding a key reads its model list first (nothing is saved if
 * that fails); every key operation is one bridge write, and the selection is saved separately as key + model.
 */
export default function ApiKeySettings({ provider, channel, current, disabled, onKeys, onSave, onChange }: {
  provider: ApiImageProvider; channel: ApiChannelView; current: boolean; disabled: boolean;
  onKeys(operation: Record<string, unknown>): Promise<ImageSettings>;
  onSave(settings: Record<string, unknown>): Promise<ImageSettings>;
  onChange(settings: ImageSettings): void;
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState(channel.defaultBaseUrl);
  const [apiKey, setApiKey] = useState("");
  const [manual, setManual] = useState<Record<string, string>>({});
  const [renaming, setRenaming] = useState<{ keyId: string; label: string } | null>(null);
  const [removing, setRemoving] = useState("");
  const saved = channel.selected ? choiceValue(channel.selected.keyId, channel.selected.model) : "";
  const [choice, setChoice] = useState(saved);
  const alive = useRef(true);
  // The parent mounts one instance per provider (keyed), so a key operation finishing after a switch lands on an unmounted form.
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // A newly saved choice replaces the one being edited.
  const [savedShown, setSavedShown] = useState(saved);
  if (savedShown !== saved) { setSavedShown(saved); setChoice(saved); }
  const locked = disabled || !!busy;
  const selectedKey = channel.keys.find(key => key.id === channel.selected?.keyId);
  const stale = !!channel.selected && !selectedKey?.models.some(model => model.id === channel.selected?.model);
  const run = async (name: string, write: () => Promise<ImageSettings>, done: string, after?: () => void) => {
    if (busy) return;
    setBusy(name); setError(""); setNotice("");
    try {
      const value = await write();
      if (!alive.current) return;
      onChange(value); after?.(); setNotice(done);
    } catch (e) { if (alive.current) setError((e as Error).message); }
    finally { if (alive.current) setBusy(""); }
  };
  const key = (operation: Record<string, unknown>) => onKeys({ provider, ...operation });
  const add = () => run("add", () => key({ action: "add", label: label.trim(), baseUrl: baseUrl.trim(), apiKey }), "已添加 Key 并读取模型列表。读取模型列表不会生图。",
    () => { setLabel(""); setApiKey(""); setBaseUrl(channel.defaultBaseUrl); });
  const save = () => {
    if (!choice) return;
    const [keyId, model] = JSON.parse(choice) as [string, string];
    void run("save", () => onSave({ provider, keyId, model }), "已保存，用于之后提交的生图任务。保存不会调用模型。");
  };
  return <div className="api-key-settings">
    <p id="image-api-help" className="fine">{help[provider]} 每个 Key 有自己的地址和模型列表，模型跟随 Key；生图失败时不会自动换用其他 Key 或渠道。</p>
    <h4>API Key</h4>
    {!channel.keys.length ? <p className="fine">尚未添加 Key。添加后会读取该 Key 可用的模型。</p>
      : <ul className="api-key-list" aria-label={`${names[provider]} API Key`}>
        {channel.keys.map(item => <li key={item.id} className="api-key-item">
          <div className="api-key-head">
            {renaming?.keyId === item.id
              ? <form className="api-key-inline" onSubmit={event => { event.preventDefault(); void run("rename", () => key({ action: "rename", keyId: item.id, label: renaming.label.trim() }), "已重命名。", () => setRenaming(null)); }}>
                <input aria-label="Key 名称" required maxLength={60} value={renaming.label} disabled={locked} onChange={event => setRenaming({ keyId: item.id, label: event.target.value })} />
                <button className="text-button" disabled={locked || !renaming.label.trim()}>保存名称</button>
                <button type="button" className="text-button" disabled={locked} onClick={() => setRenaming(null)}>取消</button>
              </form>
              : <strong>{item.label}{channel.selected?.keyId === item.id ? "（已选）" : ""}</strong>}
            <span className="fine">{item.keyHint} · {item.baseUrl}</span>
            <span className="fine">{item.models.length} 个模型{item.checkedAt ? ` · 目录读取于 ${checkedTime(item.checkedAt)}` : " · 未读取目录"}</span>
          </div>
          <div className="api-key-actions">
            <button type="button" className="text-button" disabled={locked} onClick={() => void run(`refresh:${item.id}`, () => key({ action: "refresh", keyId: item.id }), `已刷新「${item.label}」的模型列表。`)}>{busy === `refresh:${item.id}` ? "正在读取…" : "刷新模型"}</button>
            <button type="button" className="text-button" disabled={locked} onClick={() => { setRenaming({ keyId: item.id, label: item.label }); setRemoving(""); }}>重命名</button>
            {removing === item.id
              ? <>
                <button type="button" className="text-button danger" disabled={locked} onClick={() => void run(`remove:${item.id}`, () => key({ action: "remove", keyId: item.id }), `已删除「${item.label}」。`, () => setRemoving(""))}>确认删除</button>
                <button type="button" className="text-button" disabled={locked} onClick={() => setRemoving("")}>取消</button>
              </>
              : <button type="button" className="text-button danger" disabled={locked} onClick={() => { setRemoving(item.id); setRenaming(null); }}>删除</button>}
          </div>
          {removing === item.id && <p className="fine" role="alert">删除后本机不再保存这个 Key{channel.selected?.keyId === item.id ? "，当前选择会被清空，需重新选择模型" : ""}；已提交的任务不受影响。</p>}
          <details className="api-key-models">
            <summary>模型（{item.models.length}）</summary>
            <ul>{item.models.map(model => <li key={model.id}>
              <code>{model.id}</code>{model.source === "manual" && <> <span className="fine">手动</span>
                <button type="button" className="text-button" disabled={locked} aria-label={`移除手动模型 ${model.id}`} onClick={() => void run(`remove-model:${item.id}`, () => key({ action: "remove-model", keyId: item.id, model: model.id }), `已移除模型 ${model.id}。`)}>移除</button></>}
            </li>)}</ul>
            <form className="api-key-inline" onSubmit={event => { event.preventDefault(); const model = (manual[item.id] || "").trim(); void run(`add-model:${item.id}`, () => key({ action: "add-model", keyId: item.id, model }), `已添加模型 ${model}。`, () => setManual(value => ({ ...value, [item.id]: "" }))); }}>
              <input aria-label={`为「${item.label}」手动添加模型 ID`} maxLength={256} autoComplete="off" spellCheck={false} placeholder="手动添加模型 ID" value={manual[item.id] || ""} disabled={locked} onChange={event => setManual(value => ({ ...value, [item.id]: event.target.value }))} />
              <button className="text-button" disabled={locked || !(manual[item.id] || "").trim()}>添加模型</button>
            </form>
          </details>
        </li>)}
      </ul>}
    <form className="api-key-add" aria-label="添加 API Key" onSubmit={event => { event.preventDefault(); void add(); }}>
      <h4>添加 Key</h4>
      <label className="settings-pair-label">名称<input required maxLength={60} autoComplete="off" value={label} disabled={locked} placeholder="例如：主力 Key" onChange={event => setLabel(event.target.value)} /></label>
      <label className="settings-pair-label">API 地址<input type="url" required maxLength={2000} autoComplete="off" spellCheck={false} value={baseUrl} disabled={locked} aria-describedby="image-api-address-help" onChange={event => setBaseUrl(event.target.value)} /></label>
      <p id="image-api-address-help" className="fine">地址须包含版本路径，例如 {channel.defaultBaseUrl}。</p>
      <label className="settings-pair-label">API Key<input type="password" required maxLength={4096} autoComplete="off" spellCheck={false} value={apiKey} disabled={locked} aria-describedby="image-api-key-help" onChange={event => setApiKey(event.target.value)} /></label>
      <p id="image-api-key-help" className="fine">添加时会用这个 Key 读取模型列表（不生图、不计费），读取失败则不保存。Key 只保存在本机服务的私有配置中，界面只显示末四位。</p>
      <button className="text-button" disabled={locked || !label.trim() || !baseUrl.trim() || !apiKey}>{busy === "add" ? "正在读取模型…" : "读取模型并添加"}</button>
    </form>
    <form className="api-key-select" onSubmit={event => { event.preventDefault(); save(); }}>
      <SelectField label="生图模型" aria-label="生图模型" aria-describedby="image-api-model-status" aria-invalid={stale} required value={choice} disabled={locked || !channel.keys.length} onChange={event => { setChoice(event.target.value); setNotice(""); }}>
        <option value="">{channel.keys.length ? "请选择 Key 下的模型" : "请先添加 Key"}</option>
        {stale && channel.selected && <option value={saved} disabled>{channel.selected.model}（已不在「{selectedKey?.label ?? "已删除的 Key"}」的模型列表中）</option>}
        {channel.keys.map(item => <optgroup key={item.id} label={item.label}>
          {item.models.map(model => <option key={model.id} value={choiceValue(item.id, model.id)}>{model.id}</option>)}
        </optgroup>)}
      </SelectField>
      <p id="image-api-model-status" className="fine" role={stale ? "alert" : "status"}>{stale ? "所选模型已不在该 Key 的模型列表中，请重新选择，或为该 Key 手动添加此模型。"
        : current && channel.selected ? `当前使用「${selectedKey?.label}」· ${channel.selected.model}。` : "生图时，提示词和所需图片会发送给所选 Key 的服务，费用由服务商收取。"}</p>
      <button className="primary" disabled={locked || !choice || (choice === saved && (current || stale))}>{busy === "save" ? "正在保存…" : "保存生图设置"}</button>
    </form>
    <p className="fine" role="status">{notice}</p>
    {error && <div className="settings-info settings-error" role="alert">{error}</div>}
  </div>;
}
