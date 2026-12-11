// 生图组 Generation Group：一次手动生图受理的 n 张图片（n 为 1–8）。每张是一条独立的生图记录，带 `group: { id, size, index }`；
// 单张生图与分组之前的旧记录不带 group，视为大小为 1 的组。界面、提醒和本机服务都按这里的规则分组。

type Grouped = { id: string; group?: { id: string; size: number; index: number } };
type Status = "running" | "completed" | "failed" | "cancelled";
export type GenerationGroup<T extends Grouped> = { id: string; size: number; items: T[] };
export type GroupProgress = { status: Status; size: number; running: number; completed: number; failed: number };

const byGroupIndex = (a: Grouped, b: Grouped) => (a.group?.index ?? 0) - (b.group?.index ?? 0);

/** The group a generation belongs to: its group's ID, or its own for a single image. */
export const generationGroupId = (generation: Grouped): string => generation.group?.id ?? generation.id;

/** The generations of one group, in their order within the group. */
export function groupMembers<T extends Grouped>(generations: T[] = [], generation: Grouped): T[] {
  const id = generationGroupId(generation);
  return generations.filter(item => generationGroupId(item) === id).sort(byGroupIndex);
}

/** Every group of a prompt version, in the order its first image was accepted. */
export function generationGroups<T extends Grouped>(generations: T[] = []): GenerationGroup<T>[] {
  const groups = new Map<string, GenerationGroup<T>>();
  for (const item of generations) {
    const id = generationGroupId(item);
    const group = groups.get(id) ?? { id, size: item.group?.size ?? 1, items: [] };
    groups.set(id, group);
    group.items.push(item);
  }
  return [...groups.values()].map(group => ({ ...group, items: group.items.sort(byGroupIndex) }));
}

/**
 * A group's state as one task: running while any image runs; once all end, completed if any image finished,
 * failed if none finished and any failed, cancelled if every image was cancelled.
 */
export function groupProgress(items: { status: Status }[]): GroupProgress {
  const count = (status: Status) => items.filter(item => item.status === status).length;
  const running = count("running"), completed = count("completed"), failed = count("failed");
  return { status: running ? "running" : completed ? "completed" : failed ? "failed" : "cancelled", size: items.length, running, completed, failed };
}

/**
 * The stage of a running image that waits for one of the service's generation slots (bridge/generation-queue.ts).
 * It is still `running`: cancelling, restart recovery and reminders treat it like any running image.
 */
export const QUEUED_STAGE = "排队中" as const;

/** Whether a running image is waiting for a generation slot rather than talking to the model. */
export const isQueued = (generation: { status: Status; stage?: string }): boolean => generation.status === "running" && generation.stage === QUEUED_STAGE;

// 删除 Deletion：用户从画布删掉一组结果时，组内每张图记下 `deletedAt`（软删除，图片文件保留，可撤销）。没有这个字段的旧记录照常显示。
type Removable = Grouped & { status: Status; deletedAt?: string };

/** Whether the user deleted this image (with its group). */
export const isDeleted = (generation: { deletedAt?: string }): boolean => typeof generation.deletedAt === "string";

/**
 * The groups the board, gallery and reminders show: every group not deleted, each with its index among all groups, so
 * 「第 n 次」 keeps its number after an earlier group is deleted.
 */
export function shownGroups<T extends Removable>(generations: T[] = []): { group: GenerationGroup<T>; index: number }[] {
  return generationGroups(generations).map((group, index) => ({ group, index })).filter(({ group }) => !group.items.every(isDeleted));
}

/**
 * Why a group cannot be deleted now, or undefined when it can: a group that still generates, saves or waits for a save retry stays.
 * `spriteAnchor` is the job's confirmed 互动精灵 定稿帧 (`job.spriteAnchor`): every frame and the sheet are drawn from it, so it stays too.
 * `spriteBackAnchor` is the confirmed 定稿帧 of the back facing (`job.spriteBackAnchor`), kept for the same reason.
 */
export function removalProblem(items: { id?: string; status: Status; resultSavePending?: boolean }[],
  { saving = false, spriteAnchor, spriteBackAnchor }: { saving?: boolean; spriteAnchor?: string; spriteBackAnchor?: string } = {}): string | undefined {
  if (!items.length) return "生图记录不存在";
  const confirmed = [spriteAnchor, spriteBackAnchor].filter(id => id !== undefined);
  if (items.some(item => confirmed.some(id => item.id === id))) return "定稿帧已确认，不能删除";
  if (items.some(item => item.status === "running")) return "生成中的图片不能删除，请等待完成或先取消";
  // An unsaved image blocks new generations until it is saved; deleting it would hide what blocks them.
  if (items.some(item => item.resultSavePending)) return "图片尚未保存，请先重试保存";
  if (saving) return "图片正在保存，保存结束后再删除";
  return undefined;
}
