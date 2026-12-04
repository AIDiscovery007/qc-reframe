import { useRef, useState } from "react";
import { request } from "../../lib/client";
import { channelOptions } from "../../lib/runtime-switch";
import type { ImageSettings } from "../../lib/types";
import Icon from "./Icon";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "./ui/menu";

/**
 * The image channel beside 生成图片, switched from a menu that opens upward. Settings are read when it opens; a
 * channel not configured enough to generate is listed but disabled, with the settings one step away. Saving goes
 * through the shared image-settings sync, which blocks generation until fresh health confirms the new channel.
 */
export default function ChannelSwitch({ label, provider, disabled, onSave, onSettings }: {
  label: string; provider: string; disabled: boolean;
  onSave(settings: Record<string, unknown>): Promise<ImageSettings>; onSettings(): void;
}) {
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
  const choose = async (id: string) => {
    if (saving.current || id === provider) return;
    saving.current = true;
    setPending(true); setError("");
    try { await onSave({ provider: id }); }
    catch (e) { setError((e as Error).message); }
    finally { saving.current = false; setPending(false); }
  };
  return <>
    <Menu onOpenChange={open} disabled={disabled || pending}>
      <MenuTrigger className="runtime-switch" aria-label={pending ? "正在切换生图渠道" : `生图渠道：${label}，点击切换`} aria-busy={pending}>
        <span>{pending ? "正在切换…" : label}</span><Icon name="chevronUp" />
      </MenuTrigger>
      <MenuPopup side="top" align="end" className="runtime-menu">
        <MenuGroup>
          <MenuGroupLabel>生图渠道</MenuGroupLabel>
          {loadError ? <MenuItem disabled>{loadError}</MenuItem> : !settings ? <MenuItem disabled>正在读取生图设置…</MenuItem>
            : <MenuRadioGroup value={provider}>
              {channelOptions(settings).map(option => <MenuRadioItem key={option.id} value={option.id} disabled={!option.ready} closeOnClick onClick={() => void choose(option.id)}>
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
