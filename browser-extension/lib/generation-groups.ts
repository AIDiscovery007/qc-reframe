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
