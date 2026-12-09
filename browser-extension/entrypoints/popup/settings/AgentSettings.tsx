import { useEffect, useRef, useState } from "react";
import { query, request } from "../../../lib/client";
import { agentLabel, LEGACY_AGENT, type AgentCatalog, type AgentId } from "../../../lib/agents";
import ModelSettings from "./ModelSettings";
import AgentSetup from "./AgentSetup";
import { Chips, Section } from "./rows";
import { Alert, AlertDescription } from "../ui/alert";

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
    // Which other CLIs are missing only adds a marker to their pill, so it is read after the page is usable.
    void query<AgentCatalog>("/agents?detect=1").then(value => {
      if (!cancelled) setCatalog(current => current && { ...current, agents: current.agents.map(item => ({ ...item, cli: value.agents.find(found => found.id === item.id)?.cli })) });
    }, () => {});
    return () => { mounted.current = false; cancelled = true; };
  }, []);
  useEffect(() => {
    if (manageCli) { management.current?.focus({ preventScroll: true }); management.current?.scrollIntoView({ block: "start" }); }
  }, [manageCli, cliAgent]);
  const switching = loading || modelBusy || cliBusy || serviceBusy;
  const select = async (next: AgentId) => {
    if (pending.current || switching || catalog?.selected === next) return;
    pending.current = true;
    setLoading(true);
    setError("");
    try {
      const value = await request<AgentCatalog>({ type: "alchemy:agent-select", agent: next });
      if (mounted.current) { setCatalog(current => ({ ...value, agents: value.agents.map(item => ({ ...current?.agents.find(old => old.id === item.id), ...item })) })); onSelected(); }
    } catch (e) { if (mounted.current) setError((e as Error).message); }
    finally { pending.current = false; if (mounted.current) setLoading(false); }
  };
  const marker = (id: AgentId) => catalog?.agents.find(item => item.id === id)?.cli?.installed === false && id !== agent ? "bg-muted-foreground/40" : undefined;
  return <div className="agent-settings" aria-busy={loading}>
    <Section title="Agent">
      <div className="py-2.5">
        {catalog ? <Chips label="逆向 Agent" value={agent} disabled={switching} dot={marker} onChange={id => void select(id)}
          items={catalog.agents.map(item => ({ value: item.id, label: item.label }))} /> : <p className="text-sm text-muted-foreground" role="status">正在读取 Agent…</p>}
      </div>
    </Section>
    {loading && catalog && <p className="agent-selection-status sr-only" role="status">正在保存 Agent…</p>}
    {error && <Alert variant="error" className="mb-4" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
    <div className="agent-management-target outline-none" ref={management} tabIndex={-1} role="group" aria-label={`${label} 设置`}>
      {manageCli && cliAgent && cliAgent !== agent && !loading && <Alert variant="info" className="settings-info mb-4"><AlertDescription>要检查 {agentLabel(catalog, cliAgent)} CLI，请先在上方选择 {agentLabel(catalog, cliAgent)}。</AlertDescription></Alert>}
      {catalog && <AgentSetup key={agent} agent={agent} label={label} serviceBusy={serviceBusy || loading || modelBusy} onBusyChange={setCliBusy} onUpdated={() => setModelEpoch(value => value + 1)}
        onStatus={({ instructions }) => setLogin(value => value?.agent === agent && value.command === instructions?.loginCommand ? value : { agent, command: instructions?.loginCommand })}
        models={<ModelSettings key={`${agent}:${modelEpoch}`} agent={agent} agentLabel={label} serviceBusy={serviceBusy || loading || cliBusy} onBusyChange={setModelBusy} loginCommand={login?.agent === agent ? login.command : undefined} />} />}
    </div>
  </div>;
}
