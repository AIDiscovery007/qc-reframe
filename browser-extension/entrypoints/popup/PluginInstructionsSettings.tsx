import { useEffect, useId, useRef, useState } from "react";
import { request } from "../../lib/client";
import type { PluginInstructions } from "../../lib/types";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import { Section } from "./settings/rows";
import { Alert, AlertDescription } from "./ui/alert";

// The bridge stores the same normalized form, so an unchanged draft is never saved again.
const normalized = (value: string) => value.replace(/\r\n?/g, "\n").trim();

export default function PluginInstructionsSettings() {
  const id = useId();
  const [saved, setSaved] = useState<PluginInstructions>();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<"" | "load" | "save">("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const alive = useRef(false);
  const busy = useRef(false);
  const load = async () => {
    const value = await request<PluginInstructions>({ type: "alchemy:plugin-instructions" });
    if (alive.current) { setSaved(value); setDraft(value.text); }
  };
  const run = async (kind: "load" | "save", action: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true; setPending(kind); setError(""); setNotice("");
    try { await action(); }
    catch (e) { if (alive.current) setError((e as Error).message); }
    finally { busy.current = false; if (alive.current) setPending(""); }
  };
  useEffect(() => {
    alive.current = true;
    void run("load", load);
    return () => { alive.current = false; };
  }, []);
  const busyNow = pending !== "";
  const text = normalized(draft);
  const dirty = !!saved && text !== saved.text;
  const save = (next = draft) => run("save", async () => {
    const value = await request<PluginInstructions>({ type: "alchemy:plugin-instructions-save", text: next, revision: saved!.revision });
    if (!alive.current) return;
    setSaved(value); setDraft(value.text);
    setNotice(value.custom ? "已保存" : "已恢复内置");
  });

  return <Section title="插件指令" className="plugin-instructions" label="插件指令" busy={busyNow}
    aside={<span id={`${id}-count`} className="tabular-nums">{saved ? `${text.length} / ${saved.maxLength}` : ""}</span>}>
    <form className="py-3" onSubmit={event => { event.preventDefault(); if (dirty) void save(); }}>
      <Textarea aria-label="插件指令" aria-describedby={`${id}-count`} spellCheck={false} className="min-h-72 font-mono text-[13px] leading-5"
        maxLength={saved?.maxLength} value={draft} disabled={!saved || busyNow} placeholder={pending === "load" ? "正在读取…" : undefined}
        onChange={event => { setDraft(event.target.value); setNotice(""); }} />
      <div className="mt-3 flex items-center justify-end gap-2">
        <span className="me-auto text-xs text-muted-foreground" role="status">{notice}</span>
        {dirty ? <>
          <Button type="button" variant="ghost" size="sm" disabled={busyNow} onClick={() => { setDraft(saved.text); setNotice(""); }}>放弃</Button>
          <Button type="submit" size="sm" loading={pending === "save"} disabled={busyNow}>保存</Button>
        </> : saved?.custom && <Button type="button" variant="ghost" size="sm" loading={pending === "save"} disabled={busyNow} onClick={() => void save(saved.builtin)}>恢复内置</Button>}
        {error && !saved && <Button type="button" variant="ghost" size="sm" disabled={busyNow} onClick={() => void run("load", load)}>重新读取</Button>}
      </div>
      {error && <Alert variant="error" className="mt-3" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
    </form>
  </Section>;
}
