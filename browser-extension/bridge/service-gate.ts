import { bad } from "./http.ts";

// What may not run at the same time. Activity is read when an operation starts, never cached:
// - cliChanging: an Agent CLI is being installed, updated, or signed in or out
// - verifying: a model is being verified
// - working: a task, batch, session read or model verification is running
const CLI = "Agent CLI 正在安装、更新或登录，请等待完成。";
const VERIFYING = "正在验证模型，请稍候。";
const WORK = "已有任务或模型验证正在执行，请等待完成或取消。";

// Each operation lists the activity it waits for, in the order reasons are given.
// An operation with its own message gives it whatever it waits for.
type Activity = "cliChanging" | "verifying" | "working";
type Rule = { waits: (Activity | [Activity, string])[]; message?: string };
export type ServiceOperation = keyof typeof OPERATIONS;

const OPERATIONS = {
  // Reads through an Agent CLI: sessions, models, the compatibility probe.
  agent: { waits: [["cliChanging", CLI]] },
  // Starts a reverse, a generation or a batch on the selected model.
  task: { waits: [["cliChanging", CLI], ["verifying", VERIFYING]] },
  // Installs or updates an Agent CLI, or refreshes or verifies models.
  maintain: { waits: [["cliChanging", CLI], ["working", WORK]] },
  switchAgent: { waits: ["cliChanging", "working"], message: "请等待当前任务完成，再切换 Agent。" },
  restart: { waits: ["cliChanging", "working"], message: "任务、模型验证或 Agent CLI 操作执行中，请等待完成后再重启。" },
  stop: { waits: ["cliChanging", "working"], message: "任务或 Agent CLI 安装更新执行中，请等待完成后再停止服务。" },
  upgrade: { waits: ["cliChanging", "working"], message: "请等待当前任务、模型验证或 Agent CLI 操作完成后再升级。" },
} satisfies Record<string, Rule>;

/** Answers whether an operation may start now and, if not, why. */
export type ServiceGate = ReturnType<typeof createServiceGate>;

export function createServiceGate(activity: Record<Activity, () => boolean>) {
  // A wait without its own reason under an operation without a message never occurs in OPERATIONS.
  const blocked = (operation: string): string | null | undefined => {
    const rule: Rule | undefined = Object.hasOwn(OPERATIONS, operation) ? OPERATIONS[operation as ServiceOperation] : undefined;
    if (!rule) throw new Error(`未登记的服务操作：${operation}`);
    for (const wait of rule.waits) {
      const [name, reason] = Array.isArray(wait) ? wait : [wait];
      if (activity[name]()) return rule.message ?? reason;
    }
    return null;
  };
  return {
    blocked,
    assert(operation: string): void {
      const reason = blocked(operation);
      if (reason) throw bad(reason, 409);
    },
  };
}
