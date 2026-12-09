import { usePopupPortal } from "../popup-container";
import { useEffect, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import RecoveryAction from "../RecoveryAction";
import { pollWhileVisible } from "../../../lib/visible-poll";
import { query, request } from "../../../lib/client";
import type { ModelCatalog } from "../../../lib/types";
import { agentQuery, type AgentId } from "../../../lib/agents";
import { effortLabel } from "../../../lib/effort-label";
import { catalogReadHint } from "../../../lib/catalog-age";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Chips, Row, Section, StatusDot, Tip } from "./rows";

type Draft = { model: string; reasoningEffort: string };
const effortOf = (model?: ModelCatalog["models"][number]) => model?.defaultReasoningEffort || model?.supportedReasoningEfforts?.[0]?.reasoningEffort || "";

/** Choosing a model or an effort verifies and uses it at once; only the refresh button reads the list from the CLI again. */
export default function ModelSettings({ serviceBusy, loginCommand, agent, agentLabel, onBusyChange }: {
  agent: AgentId; agentLabel: string; onBusyChange(busy: boolean): void; loginCommand?: string; serviceBusy: boolean;
}) {
  const portal = usePopupPortal();
  const mounted = useRef(false);
  const pending = useRef(false);
  const modelPath = `/models${agentQuery(agent)}`;
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [draft, setDraft] = useState<Draft>({ model: "", reasoningEffort: "" });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [failedDraft, setFailedDraft] = useState("");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const draftKey = JSON.stringify([draft.model, draft.reasoningEffort]);
  const verifying = catalog?.verification?.status === "running";
  const accept = (value: ModelCatalog) => {
    setCatalog(value);
    setDraft((previous) => {
      const model = value.models.find((m) => m.model === previous.model)
        || value.models.find((m) => m.model === value.selected) || value.models.find((m) => m.isDefault) || value.models[0];
      const effort = model?.model === previous.model ? previous.reasoningEffort
        : model?.model === value.selected ? value.reasoningEffort : undefined;
      return { model: model?.model || "", reasoningEffort: model?.supportedReasoningEfforts?.some((option) => option.reasoningEffort === effort) ? effort! : effortOf(model) };
    });
  };
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    // The service keeps each Agent's list once read; only the refresh button reads it from the CLI again.
    void query<ModelCatalog>(modelPath).then((value) => { if (!cancelled) accept(value); }, (e: unknown) => {
      if (!cancelled) setError(e instanceof Error ? e.message : String(e));
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { mounted.current = false; cancelled = true; };
  }, [modelPath]);
  useEffect(() => { onBusyChange(loading || !!verifying); return () => onBusyChange(false); }, [loading, verifying, onBusyChange]);
  useEffect(() => {
    if (!verifying) return;
    let cancelled = false;
    const stop = pollWhileVisible(async () => {
      try {
        const value = await query<ModelCatalog>(modelPath);
        if (!cancelled) { accept(value); setError(""); }
      } catch (e) { if (!cancelled) setError((e as Error).message); }
      return 1500;
    });
    return () => { cancelled = true; stop(); };
  }, [verifying, modelPath]);
  const blocked = loading || !!verifying || serviceBusy;
  const act = async (type: "alchemy:models-refresh" | "alchemy:model-verify", next: Draft = draft) => {
    if (pending.current || blocked) return;
    pending.current = true;
    setLoading(true);
    if (type === "alchemy:models-refresh") setRefreshing(true);
    setError("");
    try {
      const value = await request<ModelCatalog>({ type, agent, model: next.model, reasoningEffort: next.reasoningEffort || undefined });
      if (mounted.current) { accept(value); if (type === "alchemy:model-verify") setFailedDraft(""); }
    }
    catch (e) { if (mounted.current) { setError((e as Error).message); if (type === "alchemy:model-verify") setFailedDraft(JSON.stringify([next.model, next.reasoningEffort])); } }
    finally { pending.current = false; if (mounted.current) { setLoading(false); setRefreshing(false); } }
  };
  const choose = (next: Draft) => { if (blocked) return; setDraft(next); void act("alchemy:model-verify", next); };
  const failure = catalog?.verification?.model === draft.model && catalog.verification.reasoningEffort === (draft.reasoningEffort || undefined) && catalog.verification.status === "failed" ? catalog.verification.error || `${agentLabel} 模型验证失败，请重试。` : "";
  const selected = catalog?.models.find((m) => m.model === catalog.selected);
  const model = catalog?.models.find((m) => m.model === draft.model);
  const efforts = model?.supportedReasoningEfforts || [];
  const verified = !loading && !verifying && !error && !failure && failedDraft !== draftKey
    && !!catalog?.verifiedAt && selected?.status === "verified" && catalog.selected === draft.model
    && (catalog.reasoningEffort || "") === draft.reasoningEffort;
  const state = verifying || (loading && !refreshing && !!catalog) ? { tone: "busy", label: "验证中" } as const
    : verified ? { tone: "success", label: "已验证" } as const : error || failure ? { tone: "error", label: "验证失败" } as const : { tone: "idle", label: "未验证" } as const;
  const items = catalog?.models.map((m) => ({ value: m.model, label: m.label })) ?? [];
  const problem = error || failure;
  return <Section title="模型" className="model-settings" label={`${agentLabel} 模型`} busy={loading || !!verifying}>
      <Row label="模型" hint={loading && !catalog ? "正在读取…" : state.tone === "busy" ? "验证中…" : catalogReadHint(catalog?.readAt, now)}>
        <StatusDot tone={state.tone} label={state.label} />
        {state.tone === "idle" && draft.model && <Button variant="outline" size="sm" disabled={blocked} onClick={() => void act("alchemy:model-verify")}>使用</Button>}
        <Select value={draft.model || null} items={items} disabled={blocked || !items.length}
          onValueChange={(value: string | null) => { if (value && value !== draft.model) choose({ model: value, reasoningEffort: effortOf(catalog?.models.find((m) => m.model === value)) }); }}>
          <SelectTrigger aria-label="模型" className="model-select w-52 max-w-[60vw] min-w-0"><SelectValue placeholder={loading ? "正在读取…" : "暂无可选模型"} /></SelectTrigger>
          <SelectPopup portalProps={portal}>{catalog?.models.map((m) => <SelectItem key={m.model} value={m.model} disabled={m.status === "unavailable"}>{m.label}</SelectItem>)}</SelectPopup>
        </Select>
        <Tip tip="重新读取模型列表">
          <Button variant="ghost" size="icon-sm" aria-label="刷新列表" disabled={blocked} onClick={() => void act("alchemy:models-refresh")}>
            <RefreshCwIcon className={refreshing ? "animate-spin" : ""} />
          </Button>
        </Tip>
      </Row>
      {efforts.length > 0 && <Row label="推理强度">
        <Chips label="推理强度" value={draft.reasoningEffort} disabled={blocked} onChange={(reasoningEffort) => choose({ ...draft, reasoningEffort })}
          items={efforts.map((option) => ({ value: option.reasoningEffort, label: effortLabel(option.reasoningEffort) }))} />
      </Row>}
      {problem && <div className="py-2.5 text-sm text-destructive-foreground" role="alert">{problem} {draft.model && <Button variant="ghost" size="xs" disabled={blocked} onClick={() => void act("alchemy:model-verify")}>重试</Button>}<RecoveryAction error={problem} currentSection="models" />
        {/登录/.test(problem) && loginCommand && <code className="mt-1 block font-mono text-xs text-muted-foreground">{loginCommand}</code>}</div>}
  </Section>;
}
