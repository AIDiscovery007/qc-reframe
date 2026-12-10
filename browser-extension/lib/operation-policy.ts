type Source = "extension" | "content";
type Operation = { source: Source | "any"; transport: "message" | "port" };
// Reframe's own pages ask for everything except picking images, which only the web-page overlay does.
const page = { source: "extension", transport: "message" } as const;
const connected = { source: "extension", transport: "port" } as const;
const overlay = { source: "content", transport: "message" } as const;

// This catalog describes UI requests, not notifications or reminder messages.
// The background answers each one with exactly one handler, keyed by OperationType.
export const uiOperations = {
  "alchemy:batch-preview": connected,
  "alchemy:batch-start": connected,
  "alchemy:batches": page,
  "alchemy:batch-cancel": connected,
  "alchemy:batch-retry": connected,
  // Mood boards: a subject image, an upload and a run's checks can outlast a one-shot reply.
  "alchemy:boards": page,
  "alchemy:board": page,
  "alchemy:board-create": page,
  "alchemy:board-update": connected,
  "alchemy:board-add": page,
  "alchemy:board-upload": connected,
  "alchemy:board-subject": page,
  "alchemy:board-subjects-add": connected,
  "alchemy:board-subject-image": page,
  "alchemy:project-subjects": page,
  "alchemy:run-reference": page,
  "alchemy:run-subject": page,
  "alchemy:board-delete": page,
  "alchemy:board-run-preview": connected,
  "alchemy:board-run": connected,
  // The overlay follows the same reduced-motion setting as Reframe's pages.
  "alchemy:get-motion-preference": { source: "any", transport: "message" },
  "alchemy:set-motion-preference": page,
  "alchemy:show-hidden-projects": page,
  "alchemy:set-project-hidden": page,
  "alchemy:gallery": page,
  "alchemy:projects": page,
  "alchemy:project": page,
  "alchemy:project-thumbnail": page,
  "alchemy:generation-thumbnail": page,
  "alchemy:open-workspace": page,
  "alchemy:upload-reference": page,
  "alchemy:update-project-input": connected,
  // A dev restart builds the extension before it answers, so the page waits on the bridge's deadline, not the one-shot reply's.
  "alchemy:service-restart": connected,
  "alchemy:upgrade-status": page,
  "alchemy:upgrade-settings": page,
  "alchemy:upgrade-start": page,
  "alchemy:extension-reload": page,
  "alchemy:cli-check": page,
  "alchemy:cli-update": page,
  "alchemy:cli-install": page,
  "alchemy:cli-login": page,
  "alchemy:cli-login-cancel": page,
  "alchemy:cli-login-code": page,
  "alchemy:cli-logout": page,
  "alchemy:image-models": page,
  "alchemy:image-settings": page,
  "alchemy:image-settings-save": page,
  "alchemy:image-key": page,
  "alchemy:plugin-instructions": page,
  "alchemy:plugin-instructions-save": page,
  "alchemy:agent-select": page,
  "alchemy:models-refresh": page,
  "alchemy:model-verify": page,
  "alchemy:project-views": page,
  "alchemy:save-project-view": page,
  "alchemy:state": page,
  "alchemy:start-command": page,
  "alchemy:query": page,
  "alchemy:cancel": page,
  "alchemy:reference": page,
  "alchemy:project-reference": page,
  "alchemy:open-project": page,
  "alchemy:ensure-project": page,
  "alchemy:delete-projects": page,
  "alchemy:start": connected,
  "alchemy:save-prompt": page,
  "alchemy:generate": page,
  "alchemy:sprite-anchor": page,
  "alchemy:sprite-sheet": page,
  "alchemy:save-generation": page,
  "alchemy:generation-cancel": page,
  "alchemy:generation-delete": page,
  "alchemy:generation-restore": page,
  "alchemy:generation-image": page,
  "alchemy:generation-file-action": page,
  "alchemy:workspace-handoff": page,
  "alchemy:sessions-list": connected,
  "alchemy:sessions-index": connected,
  "alchemy:select": overlay,
  "alchemy:collect": overlay,
} as const satisfies Readonly<Record<string, Operation>>;
export type OperationType = keyof typeof uiOperations;

export function operationFor(type: unknown): Operation | undefined {
  return typeof type === "string" && Object.hasOwn(uiOperations, type) ? uiOperations[type as OperationType] : undefined;
}

// One-shot requests remain accepted for older extension pages. A port may only
// invoke the operations whose bridge deadline, rather than a UI race, is final.
export function allowsOperation(operation: Operation | undefined, source: Source | undefined, transport = "message") {
  return !!operation && !!source && (operation.source === "any" || operation.source === source)
    && (transport === "message" || operation.transport === transport);
}

export function messageSource(sender: { id?: string; url?: string; frameId?: number; tab?: { id?: number; url?: string } } | undefined, extensionId: string, extensionUrl: string): Source | undefined {
  if (sender?.id !== extensionId) return;
  if (sender.url?.startsWith(extensionUrl)) return "extension";
  if (sender.tab?.id != null && sender.frameId === 0 && /^https?:/.test(sender.url || sender.tab.url || "")) return "content";
}

export const UI_RESPONSE_TIMEOUT = 35_000;
export const PORT_KEEP_ALIVE = 20_000;
export function bridgeTimeout(path: string) {
  return path.startsWith("/sessions") || path.startsWith("/batches") || path.startsWith("/boards") || path.endsWith("/input") || path === "/jobs" || path === "/restart" ? 120_000
    : path.startsWith("/models") || path.startsWith("/cli") || path === "/agents?detect=1" || path === "/image-settings/keys" ? 30_000 : 15_000;
}
