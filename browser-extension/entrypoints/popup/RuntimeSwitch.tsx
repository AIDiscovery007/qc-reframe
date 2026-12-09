import { useRef, useState } from "react";
import { query } from "../../lib/client";
import { agentQuery, type AgentCatalog, type AgentId } from "../../lib/agents";
import type { RuntimeChoice } from "../../lib/runtime-switch";
import type { ModelCatalog } from "../../lib/types";
import Icon from "./Icon";
import { usePopupPortal } from "./popup-container";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger, MenuTrigger } from "./ui/menu";

type Models = { catalog?: ModelCatalog; error?: string };
const choiceValue = (model: string, effort?: string) => JSON.stringify([model, effort ?? null]);

/**
 * The reverse Agent, model and effort beside 逆向并生图, switched from a nested menu that opens upward: Agent, then
 * that Agent's models, then the model's efforts. Each Agent's remembered choice is checked in its own submenu; picking
 * it only selects that Agent, picking anything else verifies it first. Catalogs are read when the menu opens; the
 * radio groups only show the saved choice, and an item's click is the choice, so re-picking a checked one still counts.
 */
export default function RuntimeSwitch({ label, agent, disabled, onSwitch, onSettings }: {
  label: string; agent: AgentId; disabled: boolean;
  onSwitch(choice: RuntimeChoice): Promise<void>; onSettings(): void;
}) {
  const portal = usePopupPortal();
  const [agents, setAgents] = useState<AgentCatalog>();
  const [agentsError, setAgentsError] = useState("");
  const [models, setModels] = useState<Record<string, Models>>({});
  const [pending, setPending] = useState<RuntimeChoice>();
  const [error, setError] = useState("");
  const switching = useRef(false), opened = useRef(0);
  const loadModels = (id: AgentId, round: number) => void query<ModelCatalog>(`/models${agentQuery(id)}`).then(
    catalog => { if (round === opened.current) setModels(current => ({ ...current, [id]: { catalog } })); },
    e => { if (round === opened.current) setModels(current => ({ ...current, [id]: { error: (e as Error).message } })); });
  const open = (next: boolean) => {
    if (!next) return;
    const round = ++opened.current;
    setAgentsError(""); setModels({});
    void query<AgentCatalog>("/agents").then(value => { if (round === opened.current) setAgents(value); },
      e => { if (round === opened.current) setAgentsError((e as Error).message); });
    loadModels(agent, round);
  };
  const choose = async (choice: RuntimeChoice) => {
    if (switching.current) return;
    switching.current = true;
    setPending(choice); setError("");
    try { await onSwitch(choice); }
    catch (e) { setError((e as Error).message); }
    finally { switching.current = false; setPending(undefined); }
  };
  const busy = !!pending;
  return <>
    <Menu onOpenChange={open} disabled={disabled || busy}>
      <MenuTrigger className="runtime-switch" aria-label={busy ? `正在验证 ${pending.model}` : `逆向配置：${label}，点击切换`} aria-busy={busy}>
        <span>{busy ? `正在验证 ${pending.model}…` : label}</span><Icon name="chevronUp" />
      </MenuTrigger>
      <MenuPopup portalProps={portal} side="top" align="start" className="runtime-menu">
        <MenuGroup>
          <MenuGroupLabel>逆向 Agent</MenuGroupLabel>
          {agentsError ? <MenuItem disabled>{agentsError}</MenuItem> : !agents ? <MenuItem disabled>正在读取 Agent…</MenuItem>
            : agents.agents.map(item => <AgentMenu key={item.id} id={item.id} label={item.label} current={item.id === agents.selected}
              missing={item.cli?.installed === false} models={models[item.id]} onOpen={() => { if (!models[item.id]) loadModels(item.id, opened.current); }}
              onChoose={choice => void choose(choice)} />)}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem onClick={onSettings}>插件模型设置…</MenuItem>
      </MenuPopup>
    </Menu>
    {error && <p className="runtime-switch-error" role="alert">{error}</p>}
  </>;
}

function AgentMenu({ id, label, current, missing, models, onOpen, onChoose }: {
  id: AgentId; label: string; current: boolean; missing: boolean; models?: Models;
  onOpen(): void; onChoose(choice: RuntimeChoice): void;
}) {
  const portal = usePopupPortal();
  const catalog = models?.catalog;
  const saved = catalog?.selected ? choiceValue(catalog.selected, catalog.reasoningEffort) : null;
  return <MenuSub onOpenChange={open => { if (open) onOpen(); }}>
    <MenuSubTrigger disabled={missing}>{label}{current ? "（当前）" : missing ? "（未安装）" : ""}</MenuSubTrigger>
    <MenuSubPopup portalProps={portal} align="end" className="runtime-menu">
      {models?.error ? <MenuItem disabled>{models.error}</MenuItem> : !catalog ? <MenuItem disabled>正在读取模型…</MenuItem>
        : !catalog.models.length ? <MenuItem disabled>没有可用模型</MenuItem>
        : <MenuRadioGroup value={saved}>
          {catalog.models.map(model => {
            const efforts = model.supportedReasoningEfforts || [];
            const unavailable = model.status === "unavailable";
            if (!efforts.length) return <MenuRadioItem key={model.model} value={choiceValue(model.model, catalog.selected === model.model ? catalog.reasoningEffort : undefined)} disabled={unavailable} closeOnClick onClick={() => onChoose({ agent: id, model: model.model })}>{model.label}</MenuRadioItem>;
            return <MenuSub key={model.model}>
              <MenuSubTrigger disabled={unavailable}>{model.label}{catalog.selected === model.model ? "（已选）" : ""}</MenuSubTrigger>
              <MenuSubPopup portalProps={portal} align="end" className="runtime-menu">
                <MenuGroupLabel>推理强度</MenuGroupLabel>
                {efforts.map(option => <MenuRadioItem key={option.reasoningEffort} value={choiceValue(model.model, option.reasoningEffort)} closeOnClick onClick={() => onChoose({ agent: id, model: model.model, reasoningEffort: option.reasoningEffort })}>{option.reasoningEffort}</MenuRadioItem>)}
              </MenuSubPopup>
            </MenuSub>;
          })}
        </MenuRadioGroup>}
    </MenuSubPopup>
  </MenuSub>;
}
