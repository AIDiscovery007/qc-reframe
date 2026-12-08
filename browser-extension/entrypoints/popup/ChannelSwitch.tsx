import { useRef, useState } from "react";
import { request } from "../../lib/client";
import { channelOptions, type ChannelOption } from "../../lib/runtime-switch";
import type { ImageSettings } from "../../lib/types";
import Icon from "./Icon";
import { usePopupPortal } from "./popup-container";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger, MenuTrigger } from "./ui/menu";

/** What one menu choice saves: a channel alone, or an API channel's key and model. */
type ChannelChoice = { provider: string; keyId?: string; model?: string };

/**
 * The image channel beside 生成图片, switched from a menu that opens upward. Settings are read when it opens; Codex and
 * Magpie are picked directly, while each API channel opens its keys and each key its models. A channel not configured
 * enough to generate is listed but disabled, with the settings one step away. Saving goes through the shared
 * image-settings sync, which blocks generation until fresh health confirms the new channel.
 */
export default function ChannelSwitch({ label, provider, disabled, onSave, onSettings }: {
  label: string; provider: string; disabled: boolean;
  onSave(settings: Record<string, unknown>): Promise<ImageSettings>; onSettings(): void;
}) {
  const portal = usePopupPortal();
  const [settings, setSettings] = useState<ImageSettings>();
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const saving = useRef(false), opened = useRef(0);
  const open = (next: boolean) => {
    if (!next) return;
    const round = ++opened.current;
    setLoadError("");
    void request<ImageSettings>({ type: "alchemy:image-settings" }).then(value => { if (round === opened.current) setSettings(value); },
      e => { if (round === opened.current) setLoadError((e as Error).message); });
  };
  const choose = async (choice: ChannelChoice) => {
    if (saving.current) return;
    saving.current = true;
    setPending(true); setError("");
    try { await onSave({ ...choice }); }
    catch (e) { setError((e as Error).message); }
    finally { saving.current = false; setPending(false); }
  };
  return <>
    <Menu onOpenChange={open} disabled={disabled || pending}>
      <MenuTrigger className="runtime-switch" aria-label={pending ? "正在切换生图渠道" : `生图渠道：${label}，点击切换`} aria-busy={pending}>
        <span>{pending ? "正在切换…" : label}</span><Icon name="chevronUp" />
      </MenuTrigger>
      <MenuPopup portalProps={portal} side="top" align="end" className="runtime-menu">
        <MenuGroup>
          <MenuGroupLabel>生图渠道</MenuGroupLabel>
          {loadError ? <MenuItem disabled>{loadError}</MenuItem> : !settings ? <MenuItem disabled>正在读取生图设置…</MenuItem>
            : <MenuRadioGroup value={provider}>
              {channelOptions(settings).map(option => option.keys
                ? <ApiChannelMenu key={option.id} option={option} current={option.id === provider} onSettings={onSettings}
                  onChoose={(keyId, model) => { if (option.id !== provider || !option.keys?.some(key => key.id === keyId && key.models.some(item => item.id === model && item.selected))) void choose({ provider: option.id, keyId, model }); }} />
                : <MenuRadioItem key={option.id} value={option.id} disabled={!option.ready} closeOnClick onClick={() => { if (option.id !== provider) void choose({ provider: option.id }); }}>
                  {option.label}{option.ready ? "" : "（未配置）"}
                </MenuRadioItem>)}
            </MenuRadioGroup>}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem onClick={onSettings}>生图渠道设置…</MenuItem>
      </MenuPopup>
    </Menu>
    {error && <p className="runtime-switch-error" role="alert">{error}</p>}
  </>;
}

/** One API channel's keys, each opening the models it lists; the saved key and model are marked even when another channel is current. */
function ApiChannelMenu({ option, current, onChoose, onSettings }: {
  option: ChannelOption; current: boolean; onChoose(keyId: string, model: string): void; onSettings(): void;
}) {
  const portal = usePopupPortal();
  const keys = option.keys || [];
  return <MenuSub>
    <MenuSubTrigger>{option.label}{current ? "（当前）" : keys.length ? "" : "（未配置）"}</MenuSubTrigger>
    <MenuSubPopup portalProps={portal} align="end" className="runtime-menu">
      <MenuGroupLabel>API Key</MenuGroupLabel>
      {!keys.length ? <MenuItem onClick={onSettings}>添加 API Key…</MenuItem>
        : keys.map(key => <MenuSub key={key.id}>
          <MenuSubTrigger>{key.label}{key.selected ? "（已选）" : ""}</MenuSubTrigger>
          <MenuSubPopup portalProps={portal} align="end" className="runtime-menu">
            <MenuGroupLabel>模型</MenuGroupLabel>
            {!key.models.length ? <MenuItem disabled>没有可用模型</MenuItem>
              : <MenuRadioGroup value={key.models.find(model => model.selected)?.id ?? null}>
                {key.models.map(model => <MenuRadioItem key={model.id} value={model.id} closeOnClick onClick={() => onChoose(key.id, model.id)}>{model.id}</MenuRadioItem>)}
              </MenuRadioGroup>}
          </MenuSubPopup>
        </MenuSub>)}
    </MenuSubPopup>
  </MenuSub>;
}
