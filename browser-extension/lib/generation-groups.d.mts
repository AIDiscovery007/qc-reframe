type Grouped = { id: string; group?: { id: string; size: number; index: number } };
type Status = "running" | "completed" | "failed" | "cancelled";
export type GenerationGroup<T extends Grouped> = { id: string; size: number; items: T[] };
export type GroupProgress = { status: Status; size: number; running: number; completed: number; failed: number };
export function generationGroupId(generation: Grouped): string;
export function groupMembers<T extends Grouped>(generations: T[] | undefined, generation: Grouped): T[];
export function generationGroups<T extends Grouped>(generations?: T[]): GenerationGroup<T>[];
export function groupProgress(items: { status: Status }[]): GroupProgress;
