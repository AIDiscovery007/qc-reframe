import { useEffect, useEffectEvent, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { request } from "../../lib/client";
import ApiKeySettings from "./ApiKeySettings";
import type { ImageSettings, ImageProvider, MagpieModels } from "../../lib/types";
import { usePopupPortal } from "./popup-container";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Chips, Row, Section, Tip } from "./settings/rows";
import { Alert, AlertAction, AlertDescription } from "./ui/alert";

const channels: { value: ImageProvider; label: string }[] = [{ value: "codex", label: "Codex" }, { value: "magpie", label: "Magpie" }, { value: "openai", label: "OpenAI" }, { value: "gemini", label: "Gemini" }];
const DEFAULT_MAGPIE = "http://127.0.0.1:3425";

/** Shows 已保存 beside the title for a moment after each save. */
export function useSavedFlash() {
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [shown, () => { setShown(true); clearTimeout(timer.current); timer.current = setTimeout(() => setShown(false), 1400); }] as const;
}
export function Saved({ show }: { show: boolean }) {
  return <span className={`image-saved text-xs text-muted-foreground transition-opacity ${show ? "opacity-100" : "opacity-0"}`} role="status">{show ? "已保存" : ""}</span>;
}

/**
 * The image channel and its model. A choice is saved as soon as it is complete: a channel whose model is already chosen
 * is saved when picked; otherwise picking its model saves both. A failed save keeps the choice on screen and is never retried.
 */
export default function ImageGenerationSettings({ onSave, onKeys, settingsRevision }: {
  settingsRevision: number; onSave(settings: Record<string, unknown>): Promise<ImageSettings>; onKeys(operation: Record<string, unknown>): Promise<ImageSettings>;
}) {
  const portal = usePopupPortal();
  const [saved, setSaved] = useState<ImageSettings>();
  const [provider, setProvider] = useState<ImageProvider>("codex");
  // The channel shown now: a save that lands after the user moved to another channel must leave that channel alone.
  const browsing = useRef(provider);
  useEffect(() => { browsing.current = provider; }, [provider]);
  const [address, setAddress] = useState("");
  // The address the catalog is read from; the field commits to it on blur or Enter.
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [catalog, setCatalog] = useState<MagpieModels>();
  const [catalogError, setCatalogError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [checking, setChecking] = useState(false);
  const revision = useRef(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [failed, setFailed] = useState<Record<string, unknown>>();
  const [savedShown, flash] = useSavedFlash();
  const alive = useRef(false);
  const saving = useRef(false);
  // API-channel saves made from this page; settings refreshed while one is in flight must not move the page.
  const apiSaves = useRef(0);
  // Set when the Magpie choice waits for its catalog: saved once the catalog lists the model.
  const awaitingCatalog = useRef(false);
  const editingAddress = useRef(false);
  const validAddress = /^https?:\/\//.test(baseUrl) && URL.canParse(baseUrl);
  const selectedModelAvailable = !!catalog?.models.some(item => item.id === model);
  const show = (value: ImageProvider, settings = saved) => {
    revision.current++; setChecking(false); setCatalog(undefined); setCatalogError(""); setError(""); setFailed(undefined);
    setProvider(value);
    const magpie = settings?.configs.magpie?.baseUrl || DEFAULT_MAGPIE;
    setBaseUrl(value === "magpie" ? magpie : ""); setAddress(value === "magpie" ? magpie : "");
    setModel(value === "magpie" ? settings?.configs.magpie?.model || "" : "");
  };
  const save = async (settings: Record<string, unknown>) => {
    if (saving.current) return;
    saving.current = true; setPending(true); setError(""); setFailed(undefined);
    try {
      const value = await onSave(settings);
      if (!alive.current) return;
      setSaved(value); flash();
      if (browsing.current === value.provider && value.provider === "magpie") { setModel(value.configs.magpie?.model || ""); }
    } catch (e) { if (alive.current) { setError((e as Error).message); setFailed(settings); } }
    finally { saving.current = false; if (alive.current) setPending(false); }
  };
  // Saved settings from elsewhere move the page only while it shows the saved channel and the user is not typing an address;
  // a channel the user is browsing (picked, not yet saved) stays on screen.
  const adoptSaved = useEffectEvent((value: ImageSettings) => {
    const following = !saved || browsing.current === saved.provider;
    setSaved(value);
    if (following && !editingAddress.current && !saving.current && !apiSaves.current) show(value.provider, value);
  });
  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const value = await request<ImageSettings>({ type: "alchemy:image-settings" });
        if (!cancelled) adoptSaved(value);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    const revisions = revision;
    return () => { cancelled = true; alive.current = false; revisions.current++; };
  }, [settingsRevision]);
  const choose = (value: ImageProvider) => {
    if (!saved || value === provider) return;
    awaitingCatalog.current = false;
    show(value);
    if (value === "codex") void save({ provider: "codex" });
    else if (value === "magpie") awaitingCatalog.current = saved.provider !== "magpie" && !!saved.configs.magpie?.model;
    else if (saved.provider !== value && saved.configs[value].selected) void save({ provider: value });
  };
  const commitAddress = () => {
    editingAddress.current = false;
    const next = address.trim();
    if (next === baseUrl) return;
    setBaseUrl(next); setFailed(undefined); setError("");
    // The model is kept only if the new gateway lists it; the catalog read decides.
    awaitingCatalog.current = !!model;
  };
  const shouldCheck = provider === "magpie" && !!saved && validAddress;
  const [checkTarget, setCheckTarget] = useState<{ provider: ImageProvider; baseUrl: string; validAddress: boolean; saved: ImageSettings | undefined; refresh: number }>();
  if (!checkTarget || checkTarget.provider !== provider || checkTarget.baseUrl !== baseUrl || checkTarget.validAddress !== validAddress
    || checkTarget.saved !== saved || checkTarget.refresh !== refresh) {
    setCheckTarget({ provider, baseUrl, validAddress, saved, refresh });
    setChecking(shouldCheck);
    if (shouldCheck) { setCatalog(undefined); setCatalogError(""); }
  }
  const catalogRead = useEffectEvent((value: MagpieModels) => {
    setCatalog(value);
    if (!awaitingCatalog.current) return;
    awaitingCatalog.current = false;
    if (value.models.some(item => item.id === model)) void save({ provider: "magpie", baseUrl, model });
    else setModel("");
  });
  useEffect(() => {
    if (provider !== "magpie" || !saved || !validAddress) return;
    const current = ++revision.current;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const value = await request<MagpieModels>({ type: "alchemy:image-models", baseUrl });
          if (alive.current && current === revision.current) catalogRead(value);
        } catch (e) { if (alive.current && current === revision.current) { awaitingCatalog.current = false; setCatalogError((e as Error).message); } }
        finally { if (alive.current && current === revision.current) setChecking(false); }
      })();
    }, 200);
    const revisions = revision;
    return () => { clearTimeout(timer); revisions.current++; };
  }, [provider, baseUrl, validAddress, saved, refresh]);
  const unsaved = saved && saved.provider !== provider;
  const magpieHint = !validAddress ? "地址无效" : checking ? "正在读取…" : catalogError ? catalogError
    : !catalog ? "" : !catalog.models.length ? "Magpie 中没有可用的生图模型"
    : model && !selectedModelAvailable ? "已选模型不在当前目录，请重选"
    : !model || unsaved || saved?.configs.magpie?.baseUrl !== baseUrl ? "选择模型后生效" : `Magpie ${catalog.version}`;
  const magpieProblem = !validAddress || !!catalogError || (!!catalog && (!catalog.models.length || (!!model && !selectedModelAvailable)));
  const magpieItems = catalog?.models.map(item => ({ value: item.id, label: item.name === item.id ? item.id : `${item.name} · ${item.id}` })) ?? [];
  if (model && !selectedModelAvailable) magpieItems.unshift({ value: model, label: model });
  const channelRow = <Row label="渠道">
    <Chips label="生图渠道" value={provider} disabled={!saved || pending} items={channels} onChange={choose} />
  </Row>;
  const problem = error && <div className="image-problem py-2.5"><Alert variant="error" role="alert"><AlertDescription>{error}</AlertDescription>
    {failed && <AlertAction><Button variant="outline" size="xs" disabled={pending} onClick={() => void save(failed)}>重试</Button></AlertAction>}</Alert></div>;
  if (saved && (provider === "openai" || provider === "gemini")) return <div className="image-generation-settings">
    <ApiKeySettings provider={provider} channel={saved.configs[provider]} current={saved.provider === provider} disabled={pending}
      head={channelRow} aside={<Saved show={savedShown} />} problem={problem}
      onKeys={onKeys} onChange={value => { setSaved(value); flash(); }}
      onSave={async value => {
        apiSaves.current++;
        try { const result = await onSave(value); flash(); return result; } finally { apiSaves.current--; }
      }} />
  </div>;
  return <div className="image-generation-settings">
    <Section title="生图" aside={<Saved show={savedShown} />} label="生图渠道" busy={pending || checking}>
      {channelRow}
      {provider === "magpie" && <>
        <Row label="地址">
          <Input aria-label="Magpie 地址" type="url" className="w-64 max-w-full" maxLength={2048} autoComplete="off" spellCheck={false} value={address} disabled={pending}
            onChange={event => { editingAddress.current = true; setAddress(event.target.value); }} onBlur={commitAddress}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); commitAddress(); } }} />
        </Row>
        <Row label="模型" hint={<span id="magpie-model-status" role={magpieProblem ? "alert" : "status"} className={magpieProblem ? "text-destructive-foreground" : undefined}>{magpieHint}</span>}>
          <Select value={model || null} items={magpieItems} disabled={pending || checking || !catalog?.models.length}
            onValueChange={(next: string | null) => { if (next && next !== model) { awaitingCatalog.current = false; setModel(next); void save({ provider: "magpie", baseUrl, model: next }); } }}>
            <SelectTrigger aria-label="生图模型" aria-invalid={!!catalog && !!model && !selectedModelAvailable} className="w-52 min-w-0"><SelectValue placeholder={checking ? "正在读取…" : catalog?.models.length ? "选择模型" : "暂无可选模型"} /></SelectTrigger>
            <SelectPopup portalProps={portal}>{magpieItems.map(item => <SelectItem key={item.value} value={item.value} disabled={!catalog?.models.some(found => found.id === item.value)}>{item.label}</SelectItem>)}</SelectPopup>
          </Select>
          <Tip tip="重新读取模型列表">
            <Button variant="ghost" size="icon-sm" aria-label="刷新模型" disabled={pending || checking || !validAddress} onClick={() => setRefresh(value => value + 1)}>
              <RefreshCwIcon className={checking ? "animate-spin" : ""} />
            </Button>
          </Tip>
        </Row>
      </>}
      {problem}
    </Section>
  </div>;
}
