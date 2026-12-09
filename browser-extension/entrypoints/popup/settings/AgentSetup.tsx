import { usePopupPortal } from "../popup-container";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { CheckIcon, CopyIcon, DownloadIcon, EllipsisIcon, ExternalLinkIcon, KeyRoundIcon, LogInIcon } from "lucide-react";
import { query, request } from "../../../lib/client";
import { compatibilityMessage, installHint, type CliStatus } from "../../../lib/agent-cli";
import { accountSummary, agentSetupStep, loginPrompt, type AgentAccount, type LoginMethod } from "../../../lib/agent-login";
import { pollWhileVisible } from "../../../lib/visible-poll";
import { agentQuery, type AgentId } from "../../../lib/agents";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Progress, ProgressIndicator, ProgressTrack } from "../ui/progress";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Row, Section } from "./rows";

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const openTab = (url: string) => { window.open(url, "_blank", "noopener,noreferrer"); };

function Card({ icon, title, hint, children, label }: { icon: ReactNode; title: ReactNode; hint?: ReactNode; children?: ReactNode; label: string }) {
  return <div className="agent-setup-card mb-7 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl bg-panel p-4" role="group" aria-label={label}>
    <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-background text-muted-foreground">{icon}</div>
    <div className="min-w-40 flex-1">
      <div className="text-sm">{title}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
    {children}
  </div>;
}
const loginHints: Record<string, string> = { codex: "用 ChatGPT 订阅或 API Key", claude: "用 Claude 订阅或 Console 账号", pi: "选择模型提供方" };

function Problem({ children }: { children: ReactNode }) {
  return <div className="mb-4 text-sm text-destructive-foreground" role="alert">{children}</div>;
}

/**
 * One Agent's CLI, in the order the user needs it: install it, sign in, then pick a model (`models`).
 * Install, update and sign-in run in the local service; this page shows their state and never retries them.
 */
export default function AgentSetup({ agent, label, serviceBusy, models, onBusyChange, onUpdated, onStatus }: {
  agent: AgentId; label: string; serviceBusy: boolean; models: ReactNode;
  onBusyChange(busy: boolean): void; onUpdated(): void; onStatus(status: CliStatus): void;
}) {
  const portal = usePopupPortal();
  const [cli, setCli] = useState<CliStatus>();
  const [account, setAccount] = useState<AgentAccount | null>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [addingProvider, setAddingProvider] = useState(false);
  const mounted = useRef(false);
  const revision = useRef(0);
  const acting = useRef(false);
  const completed = useRef<string | undefined>(undefined);
  const running = cli?.operation?.status === "running";
  const waiting = account?.login?.status === "waiting";
  const blocked = !!pending || running || serviceBusy;
  const step = agentSetupStep(cli, account);
  const acceptCli = (value: CliStatus) => {
    setCli(value);
    onStatus(value);
    const finished = value.operation?.status === "completed" ? value.operation.finishedAt : undefined;
    if (finished && completed.current !== finished) { completed.current = finished; onUpdated(); }
  };
  const acceptPolled = useEffectEvent(acceptCli);
  const readAccount = useEffectEvent(async () => {
    try { const value = await query<AgentAccount>(`/cli/account${agentQuery(agent)}`); return value; }
    catch { return null; }
  });
  useEffect(() => {
    mounted.current = true;
    const stop = pollWhileVisible(async () => {
      if (acting.current) return 1000;
      const current = revision.current;
      try {
        const value = await query<CliStatus>(`/cli/status${agentQuery(agent)}`);
        if (mounted.current && current === revision.current) acceptPolled(value);
      } catch (e) { if (mounted.current && current === revision.current) setError(message(e)); }
      if (mounted.current && current === revision.current) {
        const value = await readAccount();
        if (mounted.current && current === revision.current) setAccount(value);
        return value?.login?.status === "waiting" ? 1000 : 1500;
      }
      return 1500;
    });
    const revisions = revision;
    return () => { mounted.current = false; revisions.current++; stop(); };
  }, [agent]);
  useEffect(() => { onBusyChange(!!pending || running || waiting); return () => onBusyChange(false); }, [pending, running, waiting, onBusyChange]);

  const act = async <T,>(name: string, payload: Record<string, unknown>, accept: (value: T) => void) => {
    if (acting.current) return;
    acting.current = true;
    revision.current++;
    setPending(name); setError("");
    try {
      const value = await request<T>({ ...payload, agent });
      if (mounted.current) accept(value);
    } catch (e) { if (mounted.current) setError(message(e)); }
    finally { acting.current = false; revision.current++; if (mounted.current) setPending(null); }
  };
  const cliAction = (action: "check" | "install" | "update") => { if (!blocked && !waiting) void act<CliStatus>(action, { type: `alchemy:cli-${action}` }, acceptCli); };
  const login = (method: LoginMethod, extra: { provider?: string; apiKey?: string }) => {
    if (blocked) return;
    void act<AgentAccount>("login", { type: "alchemy:cli-login", method: method.id, ...extra }, value => {
      setAccount(value); setAddingProvider(false);
      const link = value.login && loginPrompt(value.login).link;
      if (value.login?.status === "waiting" && link && method.kind === "browser") openTab(link);
    });
  };
  const cancel = () => { if (account?.login) void act<AgentAccount>("cancel", { type: "alchemy:cli-login-cancel", id: account.login.id }, setAccount); };
  const submitCode = (code: string) => { if (account?.login) void act<AgentAccount>("code", { type: "alchemy:cli-login-code", id: account.login.id, code }, setAccount); };
  const logout = (provider?: string) => { if (!blocked) void act<AgentAccount>("logout", { type: "alchemy:cli-logout", ...(provider ? { provider } : {}) }, setAccount); };

  const compatibility = cli?.installed ? cli.compatibility?.error || (Object.values(cli.compatibility?.features || {}).some(feature => feature.status !== "supported") ? compatibilityMessage(cli.compatibility) : "") : "";
  const unsupported = Object.values(cli?.compatibility?.features || {}).some(feature => feature.status === "unsupported");
  const failed = cli?.operation?.status === "failed" ? cli.operation.error || cli.operation.stage : "";
  const loginFailed = account?.login?.status === "failed" ? account.login.error : "";
  const showLogin = step === "login" || (addingProvider && !!account);
  return <div className="agent-setup" aria-busy={!!pending || running || waiting}>
    {error && <Problem>{error}</Problem>}
    {step === "checking" && <p className="py-3 text-sm text-muted-foreground" role="status">正在检测 {label}…</p>}
    {step === "install" && cli && <InstallCard agent={agent} cli={cli} label={label} busy={blocked} pending={pending === "install"} onInstall={() => cliAction("install")} />}
    {step === "install" && failed && <Problem>{failed}</Problem>}
    {showLogin && account && <LoginCard key={account.login?.id ?? "start"} agent={agent} account={account} label={label} busy={blocked && !waiting} pending={pending}
      onLogin={login} onCancel={addingProvider && !waiting ? () => setAddingProvider(false) : cancel} onCode={submitCode} />}
    {showLogin && loginFailed && <Problem>{loginFailed}</Problem>}
    {step === "ready" && models}
    {cli?.installed && <Section title={`${label} CLI`} className="agent-cli-settings" label={`${label} CLI`}>
      {account?.account?.signedIn && <Row label="账号" hint={accountSummary(account)}>
        {account.providers ? <Menu>
          <MenuTrigger render={<Button variant="ghost" size="sm" disabled={blocked || waiting} />}>管理<EllipsisIcon /></MenuTrigger>
          <MenuPopup portalProps={portal} align="end">
            <MenuItem onClick={() => setAddingProvider(true)}><LogInIcon />登录其他提供方</MenuItem>
            <MenuSeparator />
            {(account.account.providers || []).map(id => <MenuItem key={id} variant="destructive" onClick={() => logout(id)}>退出 {account.providers?.find(item => item.id === id)?.label ?? id}</MenuItem>)}
          </MenuPopup>
        </Menu> : <Button variant="ghost" size="sm" disabled={blocked || waiting} loading={pending === "logout"} onClick={() => logout()}>退出登录</Button>}
      </Row>}
      {account?.accountError && <Row label="账号" hint={account.accountError} />}
      {account === null && cli.instructions?.loginCommand && <Row label="登录" hint={<code className="font-mono">{cli.instructions.loginCommand}</code>} />}
      <Row label="版本" hint={running ? cli.operation?.stage : cli.updateAvailable && !cli.canUpdate ? cli.reason || cli.instructions?.message : cli.checkError ? cli.checkError : undefined}>
        {running && <Spinner className="size-4 text-muted-foreground" />}
        <span className="cli-version text-sm tabular-nums text-muted-foreground">{cli.version || "版本未知"}</span>
        {cli.updateAvailable && cli.latestVersion && <Badge className="bg-brand text-foreground">{cli.latestVersion}</Badge>}
        {cli.updateAvailable && cli.canUpdate && <Button variant="outline" size="sm" disabled={blocked || waiting} loading={pending === "update" || running} onClick={() => cliAction("update")}>更新</Button>}
        {(cli.checkError || !cli.version || failed) && !running && <Button variant="ghost" size="sm" disabled={blocked || waiting} loading={pending === "check"} onClick={() => cliAction("check")}>重新检测</Button>}
      </Row>
      {compatibility &&<div className={`py-2.5 text-xs ${unsupported ? "text-destructive-foreground" : "text-muted-foreground"}`} role="status">{compatibility}</div>}
      {failed && <div className="py-2.5 text-sm text-destructive-foreground" role="alert">{failed}</div>}
    </Section>}
  </div>;
}

function InstallCard({ agent, cli, label, busy, pending, onInstall }: { agent: AgentId; cli: CliStatus; label: string; busy: boolean; pending: boolean; onInstall(): void }) {
  const running = cli.operation?.status === "running";
  // The service reports stages, not a percentage, so the bar is indeterminate; an install cannot be cancelled once started.
  return <Card label={`安装 ${label}`} icon={<DownloadIcon className="size-4.5" />} title={`${label} 未安装`}
    hint={running ? <div className="mt-2 flex items-center gap-3" role="status">
      <Progress value={null} className="flex-1" aria-label={`正在安装 ${label}`}><ProgressTrack className="h-1"><ProgressIndicator /></ProgressTrack></Progress>
      <span className="w-20 truncate whitespace-nowrap text-xs text-muted-foreground">{cli.operation?.stage}</span>
    </div> : !cli.canInstall && cli.instructions?.command ? <code className="font-mono">{cli.instructions.command}</code> : installHint(agent)}>
    {running ? null : cli.canInstall ? <Button size="sm" disabled={busy} loading={pending} onClick={onInstall}>安装{cli.latestVersion ? ` ${cli.latestVersion}` : ""}</Button>
      : cli.instructions?.url ? <Button variant="outline" size="sm" render={<a href={cli.instructions.url} target="_blank" rel="noreferrer" />}><ExternalLinkIcon />安装说明</Button> : null}
  </Card>;
}

function LoginCard({ agent, account, label, busy, pending, onLogin, onCancel, onCode }: {
  agent: AgentId; account: AgentAccount; label: string; busy: boolean; pending: string | null;
  onLogin(method: LoginMethod, extra: { provider?: string; apiKey?: string }): void; onCancel(): void; onCode(code: string): void;
}) {
  const portal = usePopupPortal();
  const [provider, setProvider] = useState(account.login?.provider ?? account.providers?.[0]?.id);
  const [keyMethod, setKeyMethod] = useState<LoginMethod>();
  const [apiKey, setApiKey] = useState("");
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const extra = provider ? { provider } : {};
  const [primary, ...more] = account.methods;
  const start = (method: LoginMethod) => { if (method.kind === "apiKey") setKeyMethod(method); else onLogin(method, extra); };
  const providerName = account.providers?.find(item => item.id === provider)?.label;
  const login = account.login?.status === "waiting" ? account.login : undefined;

  if (login) {
    const prompt = loginPrompt(login);
    return <Card label={`登录 ${label}`} icon={<Spinner className="size-4.5" />}
      title={prompt.code ? <span className="flex flex-wrap items-center gap-2">在验证页输入
        <code className="login-code rounded-md bg-background px-2 py-0.5 font-mono text-sm tracking-widest">{prompt.code}</code>
        <Button variant="ghost" size="icon-xs" aria-label="复制验证码" onClick={() => { void navigator.clipboard?.writeText(prompt.code!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }, () => {}); }}>{copied ? <CheckIcon /> : <CopyIcon />}</Button>
      </span> : prompt.link ? "已在新标签页打开登录页" : `等待 ${label} 登录`}
      hint={prompt.acceptsCode ? undefined : "完成后自动继续"}>
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{prompt.acceptsCode && <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (code.trim()) onCode(code.trim()); }}>
        <Input aria-label="授权码" placeholder="粘贴授权码" value={code} onChange={event => setCode(event.target.value)} className="w-40" />
        <Button type="submit" size="sm" disabled={!code.trim()} loading={pending === "code"}>提交</Button>
      </form>}
      {prompt.link && <Button variant="ghost" size="sm" render={<a href={prompt.link} target="_blank" rel="noreferrer" />}><ExternalLinkIcon />{prompt.code ? "打开验证页" : "重新打开"}</Button>}
      <Button variant="ghost" size="sm" loading={pending === "cancel"} onClick={onCancel}>取消</Button></div>
    </Card>;
  }
  if (keyMethod) return <div className="agent-setup-card mb-7 rounded-xl bg-panel p-4" role="group" aria-label={`登录 ${label}`}>
    <div className="mb-3 text-sm">{label} API Key{providerName && <span className="text-muted-foreground"> · {providerName}</span>}</div>
    <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (apiKey) onLogin(keyMethod, { ...extra, apiKey }); }}>
      <Input autoFocus type="password" aria-label="API Key" placeholder="sk-…" autoComplete="off" value={apiKey} onChange={event => setApiKey(event.target.value)} className="flex-1" />
      <Button type="button" variant="ghost" onClick={() => { setKeyMethod(undefined); setApiKey(""); }}>取消</Button>
      <Button type="submit" disabled={!apiKey || busy} loading={pending === "login"}>保存</Button>
    </form>
  </div>;
  return <Card label={`登录 ${label}`} icon={<LogInIcon className="size-4.5" />} title={`登录 ${label}`} hint={loginHints[agent]}><div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
    {account.providers && <Select value={provider ?? null} items={account.providers.map(item => ({ value: item.id, label: item.label }))} onValueChange={(value: string | null) => { if (value) setProvider(value); }}>
      <SelectTrigger size="sm" aria-label="提供方" className="w-36 min-w-0"><SelectValue /></SelectTrigger>
      <SelectPopup portalProps={portal}>{account.providers.map(item => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectPopup>
    </Select>}
    {primary && <div className="flex">
      <Button size="sm" className={more.length ? "rounded-e-none" : undefined} disabled={busy} loading={pending === "login"} onClick={() => start(primary)}>{primary.label}</Button>
      {more.length > 0 && <Menu>
        <MenuTrigger render={<Button size="icon-sm" className="rounded-s-none border-s-white/20" aria-label="其他登录方式" disabled={busy} />}><EllipsisIcon /></MenuTrigger>
        <MenuPopup portalProps={portal} align="end">{more.map(method => <MenuItem key={method.id} onClick={() => start(method)}>{method.kind === "apiKey" ? <KeyRoundIcon /> : <LogInIcon />}{method.label}</MenuItem>)}</MenuPopup>
      </Menu>}
    </div>}
    {account.account?.signedIn && <Button variant="ghost" size="sm" onClick={onCancel}>取消</Button>}
  </div></Card>;
}
