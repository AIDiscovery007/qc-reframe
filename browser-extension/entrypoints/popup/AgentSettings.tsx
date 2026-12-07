import { useEffect, useRef, useState } from "react";
import { query, request } from "../../lib/client";
import ModelSettings from "./ModelSettings";
import AgentCliSettings from "./AgentCliSettings";
import { agentLabel, LEGACY_AGENT, type AgentCatalog, type AgentId } from "../../lib/agents";

/** `manageCli` focuses the CLI management; `cliAgent` names the Agent it was opened for, the selected one without it. */
export default function AgentSettings({ serviceBusy, manageCli, cliAgent, onSelected }: {
  serviceBusy: boolean; manageCli: boolean; cliAgent?: AgentId; onSelected(): void;
}) {
  const [catalog, setCatalog] = useState<AgentCatalog>();
  const [loading, setLoading] = useState(true);
  const [modelBusy, setModelBusy] = useState(false);
  const [cliBusy, setCliBusy] = useState(false);
  const [modelEpoch, setModelEpoch] = useState(0);
  const [login, setLogin] = useState<{ agent: AgentId; command?: string }>();
  const management = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  const pending = useRef(false);
  const agent = catalog?.selected || LEGACY_AGENT;
  const label = agentLabel(catalog, agent);
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    void query<AgentCatalog>("/agents").then(value => { if (!cancelled) setCatalog(value); }, (e: unknown) => {
      if (!cancelled) setError(e instanceof Error ? e.message : String(e));
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { mounted.current = false; cancelled = true; };
  }, []);
  useEffect(() => {
    if (manageCli) { management.current?.focus({ preventScroll: true }); management.current?.scrollIntoView({ block: "start" }); }
  }, [manageCli, cliAgent]);
  const select = async (agent: AgentId) => {
    if (pending.current || loading || modelBusy || cliBusy || serviceBusy || catalog?.selected === agent) return;
    pending.current = true;
    setLoading(true);
    setError("");
    try {
      const value = await request<AgentCatalog>({ type: "alchemy:agent-select", agent });
      if (mounted.current) { setCatalog(value); onSelected(); }
    } catch (e) { if (mounted.current) setError((e as Error).message); }
    finally { pending.current = false; if (mounted.current) setLoading(false); }
  };
  return <div className="agent-settings" aria-busy={loading}>
    <header className="settings-section-heading"><h3>插件模型</h3><p className="fine">选择用于逆向提示词的 Agent 和模型。生图渠道独立配置。</p></header>
    {catalog && <fieldset className="settings-agent-cards" aria-label="逆向 Agent" disabled={serviceBusy}>
      {catalog.agents.map(agent => <label className="settings-agent-card" key={agent.id}>
        <input type="radio" name="reverse-agent" value={agent.id} checked={catalog.selected === agent.id} aria-disabled={loading || modelBusy || cliBusy || serviceBusy} onChange={() => void select(agent.id)} />
        <span><strong>{agent.label}</strong><small>{catalog.selected === agent.id ? "当前用于逆向" : "切换使用"}</small></span>
      </label>)}
    </fieldset>}
    {(loading || serviceBusy || modelBusy || cliBusy) && <p className="fine agent-selection-status" role="status">{loading ? catalog ? "正在保存 Agent…" : "正在读取 Agent…" : "当前操作完成后可切换 Agent。"}</p>}
    {error && <div className="error" role="alert">{error}</div>}
    {catalog && <ModelSettings key={`${agent}:${modelEpoch}`} agent={agent} agentLabel={label} serviceBusy={serviceBusy || loading || cliBusy} onBusyChange={setModelBusy} loginCommand={login?.agent === agent ? login.command : undefined} />}
    <div className="agent-management-target" ref={management} tabIndex={-1} role="group" aria-label={`${label} CLI 管理`}>
      {manageCli && cliAgent && cliAgent !== agent && !loading && <p className="settings-info">要检查 {agentLabel(catalog, cliAgent)} CLI，请先选择上方的 {agentLabel(catalog, cliAgent)} 卡片。</p>}
      <AgentCliSettings key={agent} agent={agent} label={label} serviceBusy={serviceBusy || loading || modelBusy} onBusyChange={setCliBusy} onUpdated={() => setModelEpoch(value => value + 1)}
        onStatus={({ instructions }) => setLogin(value => value?.agent === agent && value.command === instructions?.loginCommand ? value : { agent, command: instructions?.loginCommand })} />
    </div>
  </div>;
}
