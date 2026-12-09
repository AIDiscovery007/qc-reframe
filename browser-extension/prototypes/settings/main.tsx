// THROWAWAY: settings centre on coss UI, with one-click CLI install and in-app login. Synthetic data only.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  CheckIcon, CopyIcon, DownloadIcon, ExternalLinkIcon, EllipsisIcon, KeyRoundIcon, LogInIcon,
  PlayIcon, PlusIcon, RefreshCwIcon, TriangleAlertIcon, XIcon,
} from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";
import { Progress, ProgressIndicator, ProgressTrack } from "./ui/progress";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Spinner } from "./ui/spinner";
import { Switch } from "./ui/switch";
import { Tabs, TabsList, TabsPanel, TabsTab } from "./ui/tabs";
import { Textarea } from "./ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "./ui/tooltip";
import "./settings.css";

type AgentId = "codex" | "claude" | "pi";
type Phase = "missing" | "installing" | "loggedOut" | "loggingIn" | "ready";
type Login = { kind: "browser" | "device" | "key"; label: string };

const AGENTS: Record<AgentId, {
  name: string; version: string; latest: string; account: string;
  models: { id: string; label: string; off?: boolean }[];
  logins: Login[];
}> = {
  codex: {
    name: "Codex", version: "0.175.0", latest: "0.176.0", account: "mia.chen@example.com",
    models: [{ id: "gpt-5.5", label: "GPT-5.5" }, { id: "gpt-5.5-mini", label: "GPT-5.5 mini" }, { id: "gpt-5.4", label: "GPT-5.4", off: true }],
    logins: [{ kind: "browser", label: "用 ChatGPT 登录" }, { kind: "device", label: "设备码登录" }, { kind: "key", label: "使用 API Key" }],
  },
  claude: {
    name: "Claude", version: "2.1.332", latest: "2.1.332", account: "mia.chen@example.com",
    models: [{ id: "opus", label: "Opus 5.5" }, { id: "sonnet", label: "Sonnet 5.5" }, { id: "haiku", label: "Haiku 5.5" }],
    logins: [{ kind: "browser", label: "用 Claude 账号登录" }, { kind: "browser", label: "Console 账号（按量计费）" }, { kind: "browser", label: "SSO 登录" }],
  },
  pi: {
    name: "Pi", version: "0.31.2", latest: "0.32.0", account: "mia@studio.example",
    models: [{ id: "gpt-5.5", label: "openai-codex / GPT-5.5" }, { id: "sonnet", label: "anthropic / Sonnet 5.5" }],
    logins: [{ kind: "browser", label: "用浏览器登录" }, { kind: "device", label: "设备码登录" }, { kind: "key", label: "使用 API Key" }],
  },
};
const PI_PROVIDERS = ["OpenAI Codex", "Anthropic", "GitHub Copilot", "Google Gemini"];
const EFFORTS = ["低", "中", "高", "极高"];
type Scenario = "normal" | "missing" | "loggedOut" | "offline";

/* ---------- layout primitives ---------- */
function Section({ title, children, aside }: { title?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="mb-7 last:mb-0">
      {title && <div className="mb-1 flex h-7 items-center justify-between text-xs text-muted-foreground">{title}{aside}</div>}
      <div className="divide-y divide-border">{children}</div>
    </section>
  );
}
function Row({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-13 items-center gap-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="whitespace-nowrap text-sm">{label}</div>
        {hint && <div className="truncate text-xs text-muted-foreground">{hint}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}
function Chips({ value, items, onChange, dot }: { value: string; items: { v: string; l: string }[]; onChange: (v: string) => void; dot?: (v: string) => string | undefined }) {
  return (
    <ToggleGroup className="gap-1" size="sm" value={[value]} onValueChange={(v) => v[0] && onChange(v[0])}>
      {items.map((i) => (
        <ToggleGroupItem key={i.v} value={i.v} className="rounded-full px-3 data-pressed:bg-primary data-pressed:text-primary-foreground">
          {i.l}{dot?.(i.v) && <span className={`size-1.5 rounded-full ${dot(i.v)}`} />}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
function IconTip({ tip, children }: { tip: string; children: ReactNode }) {
  return <Tooltip><TooltipTrigger render={<span />}>{children}</TooltipTrigger><TooltipPopup>{tip}</TooltipPopup></Tooltip>;
}

/* ---------- Agent setup: install → login → models ---------- */
function InstallCard({ agent, phase, onInstall, onCancel }: { agent: AgentId; phase: Phase; onInstall: () => void; onCancel: () => void }) {
  const a = AGENTS[agent];
  const [pct, setPct] = useState(0);
  useEffect(() => {
    if (phase !== "installing") { setPct(0); return; }
    const t = setInterval(() => setPct((p) => Math.min(100, p + 7)), 160);
    return () => clearInterval(t);
  }, [phase]);
  const stage = pct < 60 ? `下载 ${a.latest}` : pct < 95 ? "校验" : "完成";
  return (
    <div className="flex items-center gap-4 rounded-xl bg-panel p-4">
      <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-background text-muted-foreground"><DownloadIcon className="size-4.5" /></div>
      <div className="min-w-0 flex-1">
        <div className="text-sm">{a.name} 未安装</div>
        {phase === "installing"
          ? <div className="mt-2 flex items-center gap-3"><Progress value={pct} className="flex-1"><ProgressTrack className="h-1"><ProgressIndicator /></ProgressTrack></Progress><span className="w-20 whitespace-nowrap text-xs tabular-nums text-muted-foreground">{stage}</span></div>
          : <div className="text-xs text-muted-foreground">装在 Reframe 自己的目录，不改动系统环境</div>}
      </div>
      {phase === "installing"
        ? <Button variant="ghost" size="sm" onClick={onCancel}>取消</Button>
        : <Button size="sm" onClick={onInstall}>安装 {a.latest}</Button>}
    </div>
  );
}

function LoginCard({ agent, phase, onStart, onCancel }: { agent: AgentId; phase: Phase; onStart: (l: Login) => void; onCancel: () => void }) {
  const a = AGENTS[agent];
  const [provider, setProvider] = useState(PI_PROVIDERS[0]!);
  const [method, setMethod] = useState<Login | null>(null);
  const [key, setKey] = useState("");
  const [copied, setCopied] = useState(false);
  const [primary, ...more] = a.logins;
  const start = (l: Login) => { setMethod(l); if (l.kind !== "key") onStart(l); };

  if (method?.kind === "key" && phase !== "loggingIn") return (
    <div className="rounded-xl bg-panel p-4">
      <div className="mb-3 text-sm">{a.name} API Key{agent === "pi" && <span className="text-muted-foreground"> · {provider}</span>}</div>
      <div className="flex gap-2">
        <Input autoFocus type="password" placeholder="sk-…" value={key} onChange={(e) => setKey(e.target.value)} className="flex-1" />
        <Button variant="ghost" onClick={() => setMethod(null)}>取消</Button>
        <Button disabled={!key} onClick={() => onStart(method)}>保存</Button>
      </div>
    </div>
  );

  if (phase === "loggingIn") return (
    <div className="flex items-center gap-4 rounded-xl bg-panel p-4">
      <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-background"><Spinner className="size-4.5 text-muted-foreground" /></div>
      <div className="min-w-0 flex-1">
        {method?.kind === "device" ? <>
          <div className="flex items-center gap-2 text-sm">在验证页输入
            <code className="rounded-md bg-background px-2 py-0.5 font-mono text-sm tracking-widest">K7QF-29XD</code>
            <Button variant="ghost" size="icon-xs" aria-label="复制" onClick={() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }}>{copied ? <CheckIcon /> : <CopyIcon />}</Button>
          </div>
          <div className="text-xs text-muted-foreground">完成后自动继续</div>
        </> : <>
          <div className="text-sm">已在新标签页打开登录页</div>
          <div className="text-xs text-muted-foreground">完成后自动继续</div>
        </>}
      </div>
      <Button variant="ghost" size="sm"><ExternalLinkIcon />{method?.kind === "device" ? "打开验证页" : "重新打开"}</Button>
      <Button variant="ghost" size="sm" onClick={onCancel}>取消</Button>
    </div>
  );

  return (
    <div className="flex items-center gap-4 rounded-xl bg-panel p-4">
      <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-background text-muted-foreground"><LogInIcon className="size-4.5" /></div>
      <div className="min-w-0 flex-1">
        <div className="text-sm">登录 {a.name}</div>
        <div className="text-xs text-muted-foreground">{agent === "claude" ? "用 Claude 订阅或 Console 账号" : agent === "pi" ? "选择模型提供方" : "用 ChatGPT 订阅或 API Key"}</div>
      </div>
      {agent === "pi" && (
        <Select value={provider} onValueChange={(v) => v && setProvider(v)}>
          <SelectTrigger size="sm" className="w-36 min-w-0"><SelectValue /></SelectTrigger>
          <SelectPopup>{PI_PROVIDERS.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectPopup>
        </Select>
      )}
      <div className="flex">
        <Button size="sm" className="rounded-e-none" onClick={() => start(primary!)}>{primary!.label}</Button>
        <Menu>
          <MenuTrigger render={<Button size="icon-sm" className="rounded-s-none border-s-white/20" aria-label="其他登录方式" />}><EllipsisIcon /></MenuTrigger>
          <MenuPopup align="end">
            {more.map((l) => <MenuItem key={l.label} onClick={() => start(l)}>{l.kind === "key" ? <KeyRoundIcon /> : <LogInIcon />}{l.label}</MenuItem>)}
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}

function ModelsPage({ scenario }: { scenario: Scenario }) {
  const initial = (): Record<AgentId, Phase> => ({
    codex: scenario === "missing" ? "missing" : scenario === "loggedOut" ? "loggedOut" : "ready",
    claude: scenario === "missing" ? "missing" : "ready",
    pi: scenario === "loggedOut" ? "loggedOut" : "ready",
  });
  const [phase, setPhase] = useState(initial);
  useEffect(() => setPhase(initial()), [scenario]);
  const [agent, setAgent] = useState<AgentId>("codex");
  const [model, setModel] = useState<Record<AgentId, string>>({ codex: "gpt-5.5", claude: "opus", pi: "gpt-5.5" });
  const [effort, setEffort] = useState("中");
  const [verify, setVerify] = useState<"idle" | "busy" | "ok">("ok");
  const [readAgo, setReadAgo] = useState("3 分钟前");
  const [refreshing, setRefreshing] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [fresh, setFresh] = useState<AgentId[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const a = AGENTS[agent], p = phase[agent];
  const set = (v: Phase, id = agent) => setPhase((s) => ({ ...s, [id]: v }));

  const runVerify = () => { setVerify("busy"); clearTimeout(timer.current); timer.current = setTimeout(() => setVerify("ok"), 900); };
  const install = () => { const id = agent; set("installing", id); timer.current = setTimeout(() => { set("loggedOut", id); setFresh((f) => [...f, id]); }, 2700); };
  const login = () => { const id = agent; set("loggingIn", id); timer.current = setTimeout(() => { set("ready", id); runVerify(); }, 3200); };
  const cancel = (back: Phase) => { clearTimeout(timer.current); set(back); };
  const dot = (id: string) => ({ missing: "bg-muted-foreground/40", installing: "bg-muted-foreground/40", loggedOut: "bg-warning", loggingIn: "bg-warning", ready: undefined } as const)[phase[id as AgentId]];

  return (
    <>
      <Section title="Agent">
        <div className="py-2.5">
          <Chips value={agent} onChange={(v) => setAgent(v as AgentId)} dot={dot} items={(Object.keys(AGENTS) as AgentId[]).map((v) => ({ v, l: AGENTS[v].name }))} />
        </div>
      </Section>

      {(p === "missing" || p === "installing") && <InstallCard agent={agent} phase={p} onInstall={install} onCancel={() => cancel("missing")} />}
      {(p === "loggedOut" || p === "loggingIn") && <LoginCard key={agent} agent={agent} phase={p} onStart={login} onCancel={() => cancel("loggedOut")} />}

      {p === "ready" && <>
        <Section title="模型">
          <Row label="模型" hint={verify === "busy" ? "验证中…" : `${readAgo}读取`}>
            <span role="status" aria-label={verify === "busy" ? "验证中" : "已连接"} className={`size-2 rounded-full ${verify === "busy" ? "animate-pulse bg-warning" : "bg-success"}`} />
            <Select value={model[agent]} onValueChange={(v) => { if (v) { setModel((m) => ({ ...m, [agent]: v })); runVerify(); } }} items={a.models.map((m) => ({ value: m.id, label: m.label }))}>
              <SelectTrigger className="w-52"><SelectValue /></SelectTrigger>
              <SelectPopup>{a.models.map((m) => <SelectItem key={m.id} value={m.id} disabled={m.off}>{m.label}</SelectItem>)}</SelectPopup>
            </Select>
            <IconTip tip="重新读取模型列表">
              <Button variant="ghost" size="icon-sm" aria-label="刷新列表" onClick={() => { setRefreshing(true); setTimeout(() => { setRefreshing(false); setReadAgo("刚刚"); }, 900); }}>
                <RefreshCwIcon className={refreshing ? "animate-spin" : ""} />
              </Button>
            </IconTip>
          </Row>
          <Row label="推理强度">
            <Chips value={effort} onChange={(v) => { setEffort(v); runVerify(); }} items={EFFORTS.map((v) => ({ v, l: v }))} />
          </Row>
        </Section>

        <Section title={`${a.name} CLI`}>
          <Row label="账号" hint={a.account}>
            <Button variant="ghost" size="sm" onClick={() => set("loggedOut")}>退出登录</Button>
          </Row>
          <Row label="版本">
            <span className="text-sm tabular-nums text-muted-foreground">{fresh.includes(agent) ? a.latest : a.version}</span>
            {a.latest !== a.version && !fresh.includes(agent) && <>
              <Badge className="bg-brand text-foreground">{a.latest}</Badge>
              <Button variant="outline" size="sm" loading={updating} onClick={() => { setUpdating(true); setTimeout(() => setUpdating(false), 1600); }}>更新</Button>
            </>}
          </Row>
        </Section>
      </>}
    </>
  );
}

/* ---------- other pages ---------- */
function Saved({ show }: { show: boolean }) {
  return <span className={`text-xs text-muted-foreground transition-opacity ${show ? "opacity-100" : "opacity-0"}`}>已保存</span>;
}
function useSaved() { const [s, set] = useState(false); const t = useRef<ReturnType<typeof setTimeout>>(undefined); return [s, () => { set(true); clearTimeout(t.current); t.current = setTimeout(() => set(false), 1400); }] as const; }

function ImagePage() {
  const [channel, setChannel] = useState("openai");
  const [saved, save] = useSaved();
  const [adding, setAdding] = useState(false);
  const [keys, setKeys] = useState([{ name: "个人", tail: "8f2a", models: ["gpt-image-2", "gpt-image-1.5", "gpt-image-1", "dall-e-3"] }, { name: "团队", tail: "c91e", models: ["gpt-image-2", "gpt-image-1.5", "gpt-image-1", "gpt-image-1-mini", "dall-e-3", "dall-e-2"] }]);
  const keyed = channel === "openai" || channel === "gemini";
  return (
    <>
      <Section title="生图" aside={<Saved show={saved} />}>
        <Row label="渠道">
          <Chips value={channel} onChange={(v) => { setChannel(v); save(); }} items={[{ v: "codex", l: "Codex" }, { v: "magpie", l: "Magpie" }, { v: "openai", l: "OpenAI" }, { v: "gemini", l: "Gemini" }]} />
        </Row>
        {channel === "magpie" && <Row label="地址"><Input className="w-64" defaultValue="http://127.0.0.1:8787" onBlur={save} /></Row>}
        <Row label="模型">
          <Select defaultValue="gpt-image-2" onValueChange={save} items={[{ value: "gpt-image-2", label: "gpt-image-2" }, { value: "gpt-image-1.5", label: "gpt-image-1.5" }]}>
            <SelectTrigger className="w-52"><SelectValue /></SelectTrigger>
            <SelectPopup><SelectItem value="gpt-image-2">gpt-image-2</SelectItem><SelectItem value="gpt-image-1.5">gpt-image-1.5</SelectItem></SelectPopup>
          </Select>
        </Row>
      </Section>
      {keyed && (
        <Section title="API Key" aside={!adding && <Button variant="ghost" size="xs" onClick={() => setAdding(true)}><PlusIcon />添加</Button>}>
          {keys.map((k) => (
            <Row key={k.tail} label={k.name} hint={<>••••{k.tail} · <Tooltip><TooltipTrigger render={<span className="cursor-default hover:text-foreground" />}>{k.models.length} 个模型</TooltipTrigger><TooltipPopup><ul className="py-0.5 font-mono text-xs leading-5">{k.models.map((m) => <li key={m}>{m}</li>)}</ul></TooltipPopup></Tooltip></>}>
              <Menu>
                <MenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`${k.name} 更多操作`} />}><EllipsisIcon /></MenuTrigger>
                <MenuPopup align="end"><MenuItem>重命名</MenuItem><MenuItem>重新读取模型</MenuItem><MenuSeparator /><MenuItem variant="destructive" onClick={() => setKeys((s) => s.filter((x) => x !== k))}>删除</MenuItem></MenuPopup>
              </Menu>
            </Row>
          ))}
          {adding && (
            <div className="grid gap-2 py-3">
              <div className="flex gap-2"><Input placeholder="名称" className="w-32" /><Input placeholder="地址（可选）" className="flex-1" /></div>
              <Input type="password" placeholder="Key" />
              <div className="flex justify-end gap-2"><Button variant="ghost" size="sm" onClick={() => setAdding(false)}>取消</Button><Button size="sm" onClick={() => { setKeys((s) => [...s, { name: "新 Key", tail: "41b0", models: ["gpt-image-2", "gpt-image-1.5", "gpt-image-1"] }]); setAdding(false); save(); }}>添加</Button></div>
            </div>
          )}
        </Section>
      )}
    </>
  );
}

const BUILTIN = "你是一名视觉分析师。观察参考图的构图、光线、色彩与材质，用可复现的语言写出生成提示词……";
function InstructionsPage() {
  const [text, setText] = useState(BUILTIN), [base, setBase] = useState(BUILTIN);
  const dirty = text !== base;
  return (
    <Section title="插件指令" aside={<span className="tabular-nums">{text.length} / 4000</span>}>
      <div className="py-3">
        <Textarea className="min-h-72 font-mono text-[13px] leading-5" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="mt-3 flex justify-end gap-2">
          {dirty ? <><Button variant="ghost" size="sm" onClick={() => setText(base)}>放弃</Button><Button size="sm" onClick={() => setBase(text)}>保存</Button></>
            : text !== BUILTIN && <Button variant="ghost" size="sm" onClick={() => { setText(BUILTIN); setBase(BUILTIN); }}>恢复内置</Button>}
        </div>
      </div>
    </Section>
  );
}

function GeneralPage() {
  const [sound, setSound] = useState(true), [vol, setVol] = useState("适中"), [motion, setMotion] = useState("跟随系统");
  return (
    <>
      <Section title="提醒">
        <Row label="完成提示音">
          {sound && <IconTip tip="试听"><Button variant="ghost" size="icon-sm" aria-label="试听"><PlayIcon /></Button></IconTip>}
          <Switch checked={sound} onCheckedChange={setSound} />
        </Row>
        {sound && <Row label="音量"><Chips value={vol} onChange={setVol} items={["轻", "适中", "清晰", "最大"].map((v) => ({ v, l: v }))} /></Row>}
        <Row label="桌面提醒"><Switch defaultChecked /></Row>
        <Row label="未读标记"><Switch defaultChecked /></Row>
      </Section>
      <Section title="外观">
        <Row label="减少动效"><Chips value={motion} onChange={setMotion} items={["跟随系统", "开", "关"].map((v) => ({ v, l: v }))} /></Row>
      </Section>
    </>
  );
}

function ServicePage({ offline }: { offline: boolean }) {
  const [restarting, setRestarting] = useState(false);
  return (
    <>
      <Section title="本机服务">
        <Row label="状态" hint={offline ? "127.0.0.1:43188 无响应" : "127.0.0.1:43188"}>
          {offline ? <Badge variant="error">未连接</Badge> : <Badge variant="success">已连接</Badge>}
          <Button variant="outline" size="sm" loading={restarting} onClick={() => { setRestarting(true); setTimeout(() => setRestarting(false), 1400); }}>重启</Button>
        </Row>
        <Row label="版本" hint="0.11.1">
          <Badge className="bg-brand text-foreground">0.12.0</Badge>
          <Button size="sm">升级</Button>
        </Row>
        <Row label="自动检查更新"><Switch defaultChecked /></Row>
      </Section>
      <Section title="本地数据">
        {[["项目", ".local/projects"], ["生成结果", ".local/images"], ["日志", ".local/logs"]].map(([k, v]) => (
          <Row key={k} label={k}><span className="font-mono text-xs text-muted-foreground">{v}</span></Row>
        ))}
      </Section>
    </>
  );
}

/* ---------- shell ---------- */
const PAGES = [
  { id: "models", label: "模型" }, { id: "image", label: "生图" }, { id: "instructions", label: "指令" },
  { id: "general", label: "通用" }, { id: "service", label: "服务" },
];
function App() {
  const [scenario, setScenario] = useState<Scenario>("normal");
  const offline = scenario === "offline";
  return (
    <TooltipProvider>
      <div className="grid min-h-full place-items-center p-6 max-sm:p-0">
        <Tabs defaultValue="models" orientation="vertical" className="h-[620px] w-[880px] max-w-full max-sm:w-full gap-0 overflow-hidden rounded-2xl bg-background shadow-[var(--shadow-pop)] max-sm:h-dvh max-sm:data-[orientation=vertical]:flex-col max-sm:rounded-none">
          <nav className="flex w-48 shrink-0 flex-col bg-panel p-3 max-sm:w-full max-sm:flex-row max-sm:items-center max-sm:p-2">
            <div className="flex h-10 items-center justify-between px-2 text-xl leading-6 max-sm:hidden">设置</div>
            <TabsList className="mt-2 w-full bg-transparent p-0 max-sm:mt-0 max-sm:data-[orientation=vertical]:flex-row max-sm:overflow-x-auto">
              {PAGES.map((pg) => (
                <TabsTab key={pg.id} value={pg.id} className="h-9 justify-start gap-2 px-3 text-sm max-sm:data-[orientation=vertical]:w-auto">
                  {pg.label}
                  {pg.id === "service" && (offline ? <TriangleAlertIcon className="ms-auto size-3.5 text-destructive" /> : <span className="ms-auto size-1.5 rounded-full bg-brand ring-1 ring-black/10" />)}
                </TabsTab>
              ))}
            </TabsList>
          </nav>
          <div className="relative min-w-0 flex-1 overflow-y-auto">
            <Button variant="ghost" size="icon-sm" aria-label="关闭" className="absolute end-3 top-3 z-10"><XIcon /></Button>
            <div className="px-8 pb-8 pt-14 max-sm:px-5 max-sm:pt-4">
              {offline && (
                <Alert variant="error" className="mb-6">
                  <TriangleAlertIcon />
                  <AlertTitle>本机服务未连接</AlertTitle>
                  <AlertDescription>设置会在连接后读取</AlertDescription>
                  <AlertAction><Button size="sm" variant="outline" onClick={() => setScenario("normal")}>重新连接</Button></AlertAction>
                </Alert>
              )}
              <TabsPanel value="models"><ModelsPage scenario={scenario} /></TabsPanel>
              <TabsPanel value="image"><ImagePage /></TabsPanel>
              <TabsPanel value="instructions"><InstructionsPage /></TabsPanel>
              <TabsPanel value="general"><GeneralPage /></TabsPanel>
              <TabsPanel value="service"><ServicePage offline={offline} /></TabsPanel>
            </div>
          </div>
        </Tabs>
      </div>
      <div className="fixed bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-background p-1 ps-3 text-xs text-muted-foreground shadow-[var(--shadow-float)]">
        <span className="whitespace-nowrap">原型状态</span>
        <ToggleGroup size="sm" value={[scenario]} onValueChange={(v) => v[0] && setScenario(v[0] as Scenario)}>
          {([["normal", "正常"], ["missing", "未安装"], ["loggedOut", "未登录"], ["offline", "服务断开"]] as const).map(([v, l]) => (
            <ToggleGroupItem key={v} value={v} className="rounded-full px-3 data-pressed:bg-primary data-pressed:text-primary-foreground">{l}</ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
