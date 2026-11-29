export type Mode = "style" | "recreate" | "reenact" | "multi-reenact" | "session";
/** 主体重演的生成方式：template 为主体进入模板画面（缺省，旧记录同此），figure 为身材重建（画风与外观取主体图）。只存 figure，缺省即 template。 */
export type ReenactVariant = "template" | "figure";
export type SubjectShape = "none" | "one" | "many";
export type AdmissionStage = "input" | "reverse" | "generate";
export type SubjectRole = "自动" | "人物" | "物品" | "服饰" | "场景" | "细节";
export type AdmittedSubject = { id: string; role: SubjectRole; detail: string; subjectImage: string };
export type Admitted = {
  mode: Mode;
  shape: SubjectShape;
  subjectCount: number;
  referenceIndex: number;
  instruction?: string;
  subjectImage?: string;
  subjects?: AdmittedSubject[];
  variant?: "figure";
};
export type Snapshot = { subjectCount: number; referenceIndex: number; instruction?: string; variant?: ReenactVariant };

export const CREATION_MODES: readonly Mode[];
export const LIMITS: {
  readonly referenceBytes: number;
  readonly subjectBytes: number;
  readonly totalBytes: number;
  readonly subjects: { readonly min: number; readonly max: number };
  readonly sessions: number;
  readonly instruction: number;
  readonly detail: number;
  readonly roles: readonly SubjectRole[];
};
export const MODE_LABELS: Readonly<Record<Mode, string>>;
export const VARIANT_LABELS: Readonly<Record<ReenactVariant, string>>;
export function isCreationMode(value: unknown): value is Mode;
export function subjectShape(mode: unknown, hasSubject: boolean): SubjectShape;
export function imageFormat(value: unknown): "png" | "jpeg" | "webp" | undefined;
export function parseImageDataUrl(value: unknown): { format: "png" | "jpeg" | "webp"; data: string } | undefined;
export function imageBytes(value: unknown): number;
export function admitReference(bytes: number): void;
export function admitSubject(bytes: number): void;
export function referenceLabel(mode: unknown): "参考图" | "参考模板";
export function acceptsVariant(mode: unknown, value: unknown): boolean;
export function admitInput(mode: unknown, body: Record<string, any> | undefined, options: { stage: AdmissionStage; reference?: { bytes: number; entering: boolean } }): Admitted;
export function orderImages<T>(reference: T | undefined, subjects: readonly T[], referenceIndex?: number): { images: T[]; referenceIndex: number; subjectNumbers: number[] };
export function orderedImageIds(subjectIds: readonly string[], referenceIndex: number): string[];
export function moveImage(subjectIds: readonly string[], referenceIndex: number, id: string, delta: number): { subjectIds: string[]; referenceIndex: number } | undefined;
export function readSnapshot(record: Record<string, any>): Snapshot;
