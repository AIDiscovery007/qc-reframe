// 创作路径 Creation Mode：六条路径各自接受哪些输入、上限、图序，以及旧记录缺字段时的解释。
// UI、扩展后台、本机服务与合成预览共用这一份规则；本文件只做纯计算，不依赖 Node 或浏览器 API，也不导入其他文件（预览把它整份嵌入脚本）。
// 图片的 data URL 格式在此识别与受理、按 base64 长度计算字节数；文件头由解码方（bridge/http.ts decodeImage）检查。

export type Mode = "style" | "recreate" | "reenact" | "multi-reenact" | "session" | "sprite";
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
  sprite?: Partial<SpriteSettings>;
};
export type Snapshot = { subjectCount: number; referenceIndex: number; instruction?: string; variant?: ReenactVariant };
export type ImageFormat = "png" | "jpeg" | "webp";
export type ReverseIntent = "session" | "multi" | "figure" | "reenact" | "paired" | "recreate" | "style" | "sprite";
/** An unvalidated request or stored record; every field is checked before use. */
export type Fields = Record<string, unknown>;
/** 互动精灵的视角：横版、等距、俯视。 */
export type SpriteView = "platformer" | "isometric" | "top-down";
/** 互动精灵的设置快照：视角、动作、帧数、可缺省的画风倾向，以及是否另画背面朝向（缺省与旧记录只有正面；横版不提供）。 */
export type SpriteSettings = { view: SpriteView; action: string; frameCount: number; style?: string; back?: true };

export const CREATION_MODES: readonly Mode[] = Object.freeze(["style", "recreate", "reenact", "multi-reenact", "session", "sprite"]);

const MB = 1024 * 1024;
export const LIMITS = Object.freeze({
  /** Every reference or subject image, as stored and sent: one limit for both. */
  imageBytes: 5 * MB,
  totalBytes: 16 * MB,
  /** A picked image file before the page shrinks it to `imageBytes`. */
  uploadBytes: 20 * MB,
  subjects: Object.freeze({ min: 2, max: 6 }),
  sessions: 5,
  instruction: 20000,
  detail: 2000,
  roles: Object.freeze<SubjectRole[]>(["自动", "人物", "物品", "服饰", "场景", "细节"]),
  sprite: Object.freeze({ frames: Object.freeze({ min: 4, max: 8 }), action: 200, style: 500, durationMs: Object.freeze({ min: 40, max: 2000 }) }),
});

const UPLOAD_TYPES = Object.freeze(["image/png", "image/jpeg", "image/webp"]);
/** 用户选择的图片文件在页面压缩前是否可读：PNG、JPEG 或 WebP，且不超过 20 MB；可读时返回空串。 */
export function uploadProblem(file: { type: string; size: number }): string {
  return UPLOAD_TYPES.includes(file.type) && file.size <= LIMITS.uploadBytes ? "" : "请上传不超过 20 MB 的 PNG、JPEG 或 WebP 图片";
}

/** 用户可见的路径名，按选择器顺序。 */
export const MODE_LABELS: Readonly<Record<Mode, string>> = Object.freeze({ style: "提取风格", recreate: "完整复刻", reenact: "主体重演", "multi-reenact": "多图重演", session: "会话创作", sprite: "互动精灵" });
/** 主体重演的生成方式，缺省在前；记录里只保存 figure。 */
export const VARIANT_LABELS: Readonly<Record<ReenactVariant, string>> = Object.freeze({ template: "主体进入模板画面", figure: "身材重建" });
/** 互动精灵的视角，按选择器顺序。 */
export const SPRITE_VIEWS: readonly SpriteView[] = Object.freeze(["platformer", "isometric", "top-down"]);
export const SPRITE_VIEW_LABELS: Readonly<Record<SpriteView, string>> = Object.freeze({ platformer: "横版", isometric: "等距", "top-down": "俯视" });

// 每条路径的主体形态：none 不接受主体，optional 可选一张，one 需要一张，many 需要一组；只有会话创作接受会话。互动精灵以项目参考图（用户的照片）为角色来源，不收主体图。
const SUBJECTS: Record<Mode, "none" | "optional" | "one" | "many"> = { style: "optional", recreate: "none", reenact: "one", "multi-reenact": "many", session: "none", sprite: "none" };

const fail = (message: string) => Object.assign(new Error(message), { status: 400 });
const sent = (value: unknown) => value !== undefined;
// The fields of an object-shaped value; anything else has none, so reading a field gives undefined as plain property access did.
const fieldsOf = (value: unknown): Fields => (value !== null && typeof value === "object" ? value as Fields : {});
const isRole = (value: unknown): value is SubjectRole => LIMITS.roles.some(role => role === value);
const IMAGE_HEADER = /^data:image\/(png|jpeg|webp);base64,/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const SUBJECT_ID = /^[\w-]{1,100}$/;

/** The format a data URL declares in its header (PNG, JPEG or WebP), without looking at its data; undefined otherwise. */
export function imageFormat(value: unknown): ImageFormat | undefined {
  return typeof value === "string" ? IMAGE_HEADER.exec(value)?.[1] as ImageFormat | undefined : undefined;
}

/**
 * Decoded size from the length of a padded base64 data URL, without scanning or decoding the data,
 * so callers can refuse an oversized image before parsing it; 0 when the header or the length is not an image's.
 */
export function imageBytes(value: unknown): number {
  const format = imageFormat(value);
  if (!format || typeof value !== "string") return 0;
  const length = value.length - `data:image/${format};base64,`.length;
  return length > 0 && length % 4 === 0 ? length / 4 * 3 - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0) : 0;
}

/** A PNG, JPEG or WebP image as a padded base64 data URL: its format and base64 text, or undefined for anything else. */
export function parseImageDataUrl(value: unknown): { format: ImageFormat; data: string } | undefined {
  const format = imageFormat(value);
  if (!imageBytes(value) || !format || typeof value !== "string") return undefined;
  const data = value.slice(`data:image/${format};base64,`.length);
  return BASE64.test(data) ? { format, data } : undefined;
}

/** An image the user sends: a PNG, JPEG or WebP data URL with padded base64, or a refusal in the user's words. Each image kind keeps its own size limit. */
export function admitImageDataUrl(value: unknown): { format: ImageFormat; data: string } {
  const image = parseImageDataUrl(value);
  if (!image) throw fail(imageFormat(value) ? "图片编码无效，请重新上传" : "仅支持 PNG、JPEG、WebP 图片");
  return image;
}

/** Records of a mode this version does not know (left by a rollback or a newer version) stay on disk untouched; callers skip them. */
export const isCreationMode = (value: unknown): value is Mode => typeof value === "string" && Object.hasOwn(SUBJECTS, value);

/** 本次输入的主体形态：提取风格带主体时为一张，其余路径固定。 */
export function subjectShape(mode: unknown, hasSubject: boolean): SubjectShape {
  const kind = isCreationMode(mode) ? SUBJECTS[mode] : "none";
  return kind === "optional" ? (hasSubject ? "one" : "none") : kind;
}

/** 路径是否接受主体图：完整复刻、会话创作与互动精灵只用参考图，其余路径可带或需要主体。 */
export const takesSubject = (mode: unknown): boolean => isCreationMode(mode) && SUBJECTS[mode] !== "none";

/** 提取风格不带主体逆向时只得到通用风格提示词：可以复制，不能生图。 */
export const isGenericStyle = (mode: unknown, hasSubject: boolean): boolean => isCreationMode(mode) && SUBJECTS[mode] === "optional" && !hasSubject;

/** 生图前（手动或逆向后自动）：通用风格提示词需要先补充主体并重新逆向。 */
export function admitGeneration(mode: unknown, hasSubject: boolean): void {
  if (isGenericStyle(mode, hasSubject)) throw fail("通用风格需要先补充主体图并重新逆向，才能生成图片");
}

/** A reference entering storage (new project, replaced reference, start without a project) is at most 5 MB; stored ones are never rechecked. */
export function admitReference(bytes: number): void {
  if (bytes > LIMITS.imageBytes) throw fail("参考图最多 5 MB，请压缩后重试");
}

/** Every subject image is at most 5 MB, alone or in a list. */
export function admitSubject(bytes: number): void {
  if (bytes > LIMITS.imageBytes) throw fail("主体图最多 5 MB，请压缩后重试");
}

function admitSubjectImage(value: unknown): asserts value is string {
  if (typeof value !== "string") throw fail("主体图片无效");
  admitSubject(imageBytes(value));
  admitImageDataUrl(value);
}

/**
 * A subject list on its own, wherever it is checked: 2–6 subjects (`min` lowers the floor for a saved draft), unique ids, known roles,
 * text details, and images that are PNG, JPEG or WebP data URLs of at most 5 MB. `pending` lets a draft kept in the extension hold
 * an entry whose image is still "" (not yet chosen); the local service never stores one.
 * Throws one message per rule; returns the entries with only the fields this module rules on and trimmed details.
 */
export function admitSubjects(subjects: unknown, { min = LIMITS.subjects.min, pending = false }: { min?: number; pending?: boolean } = {}): AdmittedSubject[] {
  if (!Array.isArray(subjects) || subjects.length < min || subjects.length > LIMITS.subjects.max)
    throw fail(`多图重演需要 ${LIMITS.subjects.min}–${LIMITS.subjects.max} 张主体图`);
  const ids = new Set<string>();
  const admitted: { id: string; role: SubjectRole; detail: string; subjectImage: unknown }[] = [];
  for (const entry of subjects as unknown[]) {
    const item = fieldsOf(entry);
    if (!entry || typeof item.id !== "string" || !SUBJECT_ID.test(item.id) || ids.has(item.id)) throw fail("主体编号无效或重复");
    ids.add(item.id);
    if (!isRole(item.role)) throw fail("主体职责无效");
    if (typeof item.detail !== "string") throw fail("补充要求必须是文本");
    if (item.detail.length > LIMITS.detail) throw fail(`补充要求最多 ${LIMITS.detail} 字符`);
    admitted.push({ id: item.id, role: item.role, detail: item.detail, subjectImage: item.subjectImage });
  }
  for (const { subjectImage } of admitted) if (!pending || subjectImage !== "") admitSubjectImage(subjectImage);
  // A pending draft entry keeps its image "", the one value admitSubjectImage skipped.
  return admitted.map(({ id, role, detail, subjectImage }) => ({ id, role, detail: detail.trim(), subjectImage: subjectImage as string }));
}

/** 参考图的称呼：主体进入其画面的路径称参考模板，互动精灵从中取角色故称照片，其余称参考图。 */
export const referenceLabel = (mode: unknown): "参考图" | "参考模板" | "照片" =>
  mode === "reenact" || mode === "multi-reenact" ? "参考模板" : mode === "sprite" ? "照片" : "参考图";

/** 生成方式只属于主体重演；缺省为主体进入模板画面。 */
export const acceptsVariant = (mode: unknown, value: unknown): boolean => value === undefined || (value === "figure" && mode === "reenact");

/** 请求或已冻结任务里的生成方式不属于该路径时，用同一句话拒绝。 */
export function admitVariant(mode: unknown, value: unknown): void {
  if (!acceptsVariant(mode, value)) throw fail("生成方式无效，仅主体重演可选身材重建");
}

const isSpriteView = (value: unknown): value is SpriteView => SPRITE_VIEWS.some(view => view === value);

/** 该视角是否提供背面朝向：等距与俯视提供；横版单向加镜像，不提供。 */
export const spriteOffersBack = (view: unknown): boolean => view === "isometric" || view === "top-down";

/**
 * 互动精灵的设置，在逆向请求与保存的输入里同一套规则。每条规则一句拒绝（status 400），不丢弃、不改写错误的值。
 * - 逆向（缺省）：视角、动作、帧数必填；画风倾向可缺省。返回只含已知字段，文本去掉首尾空白，空的画风倾向不保留。
 * - 草稿 `draft`：保存半填的表单，每个字段都可缺省，已填的字段原样保留（不去空白，动作可为空），但填了错误的值同样拒绝。
 * - 背面朝向 `back` 两处同一规则：只在为 true 时保留，false 等同缺省；不是布尔值拒绝；视角不提供背面时拒绝。
 *   草稿还没选视角时可以先带着它，视角选定后再按视角判断。
 */
export function admitSpriteSettings(value: unknown, options?: { draft?: false }): SpriteSettings;
export function admitSpriteSettings(value: unknown, options: { draft: boolean }): Partial<SpriteSettings>;
export function admitSpriteSettings(value: unknown, { draft = false }: { draft?: boolean } = {}): Partial<SpriteSettings> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw fail("精灵设置无效");
  const { view, action, frameCount, style, back } = value as Fields;
  const { frames, action: actionMax, style: styleMax } = LIMITS.sprite;
  if ((!draft || view !== undefined) && !isSpriteView(view)) throw fail("精灵视角无效");
  if (!draft || action !== undefined) {
    if (typeof action !== "string" || (!draft && !action.trim())) throw fail("互动精灵需要动作");
    if ((draft ? action : action.trim()).length > actionMax) throw fail(`动作最多 ${actionMax} 字符`);
  }
  if ((!draft || frameCount !== undefined) && (typeof frameCount !== "number" || !Number.isInteger(frameCount) || frameCount < frames.min || frameCount > frames.max))
    throw fail(`帧数须为 ${frames.min}–${frames.max} 的整数`);
  if (style !== undefined) {
    if (typeof style !== "string") throw fail("画风倾向必须是文本");
    if ((draft ? style : style.trim()).length > styleMax) throw fail(`画风倾向最多 ${styleMax} 字符`);
  }
  if (back !== undefined && typeof back !== "boolean") throw fail("背面朝向设置无效");
  // A draft that has not picked its view yet may already carry the back facing; any picked view must offer it.
  if (back === true && (!draft || view !== undefined) && !spriteOffersBack(view)) throw fail("横版不提供背面朝向");
  // The checks above narrowed every present field to its admitted type.
  const typed = value as Partial<SpriteSettings>;
  // Kept only when asked for, so settings without a back facing carry no extra key.
  const withBack = back === true ? { back: true as const } : {};
  if (draft) return {
    ...(view !== undefined ? { view: typed.view } : {}), ...(action !== undefined ? { action: typed.action } : {}),
    ...(frameCount !== undefined ? { frameCount: typed.frameCount } : {}), ...(style !== undefined ? { style: typed.style } : {}),
    ...withBack,
  };
  const trimmedStyle = typed.style?.trim();
  return { view: typed.view, action: (action as string).trim(), frameCount: typed.frameCount, ...(trimmedStyle ? { style: trimmedStyle } : {}), ...withBack };
}

/** 两份精灵设置（可为草稿）是否相同：逐字段比较，不看字段顺序；都缺省也算相同。是否含背面也是设置的一部分。 */
export function sameSpriteSettings(a: Partial<SpriteSettings> | undefined, b: Partial<SpriteSettings> | undefined): boolean {
  return (["view", "action", "frameCount", "style", "back"] as const).every(key => a?.[key] === b?.[key]);
}

/**
 * 逆向按哪种意图分析图片：会话创作、多图重演、身材重建、主体重演、提取风格带主体（保留结构只换画法）、完整复刻、通用风格、互动精灵。
 * Agent adapter 按这个名称取图注；新增路径或生成方式只改这里和图注表。
 */
export function reverseIntent(mode: unknown, { hasSubject = false, variant }: { hasSubject?: boolean; variant?: unknown } = {}): ReverseIntent {
  if (!isCreationMode(mode)) throw fail("无效逆向模式");
  if (mode === "reenact") return variant === "figure" ? "figure" : "reenact";
  if (mode === "multi-reenact") return "multi";
  if (mode === "style") return hasSubject ? "paired" : "style";
  return mode;
}

/**
 * What a generation attaches, as each channel checks it again where it runs; returns the problem in the user's words, or undefined.
 * `reference` and `subject` say whether each is attached; `subjectPaths` are a subject list's files and `subjects` its entries;
 * `anchor` is the confirmed anchor image a 互动精灵 image is drawn from, attached before the photo: a frame's own facing's anchor,
 * or the front anchor for the back anchor. Which facing and role an image has is lib/sprite.ts spriteAttachment's to say.
 */
export function attachmentProblem(mode: unknown, { reference, subject, subjectPaths, subjects, anchor }: { reference?: unknown; subject?: unknown; subjectPaths?: readonly unknown[]; subjects?: readonly unknown[]; anchor?: unknown }): string | undefined {
  const anySubject = !!(subject || subjectPaths || subjects);
  // 互动精灵：定稿帧只附在以它为依据的图上（分帧，以及依据正面定稿帧的背面定稿帧），照片（参考图）每次都要附。
  if (anchor !== undefined && mode !== "sprite") return "只有互动精灵的分帧与背面生成附带定稿帧";
  if (mode === "sprite" && !reference) return "互动精灵缺少照片";
  if (mode === "session" && (!reference || anySubject)) return "会话创作需要一张风格参考图，不接受主体图";
  if (mode === "recreate" && anySubject) return "完整复刻不接受主体图";
  if (mode === "sprite" && anySubject) return "互动精灵不接受主体图";
  if (subjectPaths && (!reference || subjectPaths.length < LIMITS.subjects.min || subjectPaths.length > LIMITS.subjects.max || subjectPaths.length !== subjects?.length))
    return "多图任务缺少主体图快照";
  return undefined;
}

// Each stage receives its own request shape; read the fields this module rules on.
type RequestFields = {
  sprite?: unknown; offersSprite?: boolean;
  instruction?: unknown; instructionNull?: boolean; instructionRequired?: boolean; subjectImage?: unknown; subjects?: unknown; variant?: unknown;
  hasSubject: boolean; offersSubject: boolean; offersSessions: boolean; offersSingle: boolean; offersMany: boolean; offersEdit: boolean; draft?: boolean;
};

function requestFields(stage: AdmissionStage, body: Fields): RequestFields {
  const reenact = fieldsOf(body.reenact);
  if (stage === "reverse") return {
    sprite: body.sprite, offersSprite: sent(body.sprite),
    instruction: body.instruction ?? reenact.basePrompt, instructionNull: body.instruction === null,
    subjectImage: reenact.subjectImage, subjects: reenact.subjects, variant: reenact.variant,
    hasSubject: sent(body.reenact), offersSubject: sent(body.reenact) || sent(body.subjectImage) || sent(body.subjects),
    offersSessions: sent(body.sessionIds), offersSingle: false, offersMany: false, offersEdit: false,
  };
  if (stage === "input") {
    const subjectImage = body.subjectImage === "" ? undefined : body.subjectImage;
    return {
      sprite: body.sprite, offersSprite: sent(body.sprite),
      instruction: body.instruction, instructionRequired: true, subjectImage, subjects: body.subjects, variant: body.variant,
      hasSubject: sent(subjectImage), offersSubject: sent(subjectImage) || sent(body.subjects),
      offersSessions: sent(body.sessionIds), offersSingle: sent(body.subjectImage), offersMany: sent(body.subjects), offersEdit: false, draft: true,
    };
  }
  if (stage === "generate") return {
    subjectImage: body.subjectImage, subjects: body.subjects,
    hasSubject: sent(body.subjectImage), offersSubject: sent(body.subjectImage) || sent(body.subjects),
    offersSessions: false, offersSingle: sent(body.subjectImage), offersMany: sent(body.subjects), offersEdit: sent(body.edit),
  };
  throw new Error(`未知受理阶段：${String(stage)}`);
}

/**
 * Admit one request for a path at a stage, before anything is stored or any Agent runs.
 * - stage "input": a saved draft (POST /projects/:id/input); the instruction is required as text except for 互动精灵, and it and the
 *   sprite settings are kept as typed.
 * - stage "reverse": a reverse request (POST /jobs); legacy `reenact.basePrompt` counts as the instruction, which is trimmed;
 *   互动精灵 requires its sprite settings and needs no instruction.
 * Only 互动精灵 takes `sprite` settings; any other path that sends them is refused, never stripped.
 * - stage "generate": the inputs a generation attaches. `stored` is how many subject images the job kept for its path (0, 1 or its list);
 *   they stand in when none are sent and, like a stored reference, are not rechecked.
 * `reference.entering` is true only when the reference is new to the project; stored references are not rechecked.
 * Subject images are admitted here as data URLs (format and size); their file headers are checked when they are decoded.
 * Throws `Error` with `status: 400` and one message per rule. Returns the normalized fields.
 */
export function admitInput(mode: unknown, body: Fields | undefined, { stage, reference = { bytes: 0, entering: false }, stored = 0 }: { stage: AdmissionStage; reference?: { bytes: number; entering: boolean }; stored?: number }): Admitted {
  if (!isCreationMode(mode)) throw fail("无效逆向模式");
  const label = MODE_LABELS[mode], kind = SUBJECTS[mode];
  const fields = requestFields(stage, body ?? {});
  const standIn = stage === "generate" && !fields.offersSubject ? stored : 0;
  const shape = subjectShape(mode, fields.hasSubject || standIn > 0);

  if (kind === "none" && fields.offersSubject) throw fail(`${label}不接受主体图`);
  if ((kind === "one" || kind === "optional") && fields.offersMany) throw fail(`${label}不接受多张主体图`);
  if (kind === "many" && fields.offersSingle) throw fail("多图重演请使用主体列表");
  if (mode !== "session" && fields.offersSessions) throw fail(`${label}不接受会话输入`);
  if (mode !== "recreate" && fields.offersEdit) throw fail(`${label}不支持原图编辑`);
  admitVariant(mode, fields.variant);
  if (mode !== "sprite" && fields.offersSprite) throw fail(`${label}不接受精灵设置`);
  let sprite: Partial<SpriteSettings> | undefined;
  if (mode === "sprite" && stage === "reverse") {
    if (!fields.offersSprite) throw fail("互动精灵需要精灵设置");
    sprite = admitSpriteSettings(fields.sprite);
  } else if (mode === "sprite" && fields.offersSprite) sprite = admitSpriteSettings(fields.sprite, { draft: true });

  // 互动精灵的草稿只存精灵设置，不要求任务指令；送了指令仍须是文本。
  const instructionRequired = fields.instructionRequired && mode !== "sprite";
  if (fields.instructionNull || (instructionRequired || sent(fields.instruction)) && typeof fields.instruction !== "string") throw fail("任务指令必须是文本");
  let instruction = typeof fields.instruction === "string" ? fields.instruction : undefined;
  if (instruction !== undefined && instruction.length > LIMITS.instruction) throw fail(`任务指令最多 ${LIMITS.instruction} 字符`);
  if (stage === "reverse") instruction = instruction?.trim();

  let subjectImage: string | undefined, subjects: AdmittedSubject[] | undefined;
  if (shape === "many" && !standIn) subjects = admitSubjects(fields.subjects ?? (fields.draft ? [] : undefined), { min: fields.draft ? 0 : LIMITS.subjects.min });
  else if (shape === "one" && !standIn) {
    const offered = fields.subjectImage === "" ? undefined : fields.subjectImage;
    if (offered === undefined && !fields.draft) throw fail(`${label}需要主体图`);
    if (offered !== undefined) { admitSubjectImage(offered); subjectImage = offered; }
  }
  if (stage === "reverse" && (shape !== "none" || mode === "session") && !instruction) throw fail(`${label}需要任务指令`);

  if (reference.entering) admitReference(reference.bytes);
  const images = subjects ? subjects.map(item => item.subjectImage) : subjectImage !== undefined ? [subjectImage] : [];
  if (images.reduce((total, image) => total + imageBytes(image), reference.bytes) > LIMITS.totalBytes) throw fail("全部图片合计最多 16 MB，请压缩后重试");

  const subjectCount = images.length + standIn;
  const referenceIndex = body?.referenceIndex === undefined ? 0 : body.referenceIndex;
  if (typeof referenceIndex !== "number" || !Number.isInteger(referenceIndex) || referenceIndex < 0 || referenceIndex > subjectCount) throw fail("参考图顺序无效，请重新调整图片顺序");
  return {
    mode, shape, subjectCount, referenceIndex,
    ...(instruction !== undefined ? { instruction } : {}),
    ...(subjectImage !== undefined ? { subjectImage } : {}),
    ...(subjects ? { subjects } : {}),
    ...(sprite ? { sprite } : {}),
    // admitVariant above accepts no variant but figure.
    ...(fields.variant ? { variant: "figure" as const } : {}),
  };
}

/**
 * Number the attached images: the reference goes at `referenceIndex` among the subjects.
 * A missing index is the legacy subject-first order. An index that does not fit is refused, never clamped.
 */
export function orderImages<T>(reference: T | undefined, subjects: readonly T[], referenceIndex: number = subjects.length): { images: T[]; referenceIndex: number; subjectNumbers: number[] } {
  if (!Number.isInteger(referenceIndex) || referenceIndex < 0 || referenceIndex > subjects.length) throw fail("参考图顺序无效，请重新调整图片顺序");
  const images = [...subjects];
  if (reference) images.splice(referenceIndex, 0, reference);
  return { images, referenceIndex, subjectNumbers: subjects.map((_, index) => index + 1 + Number(index >= referenceIndex)) };
}

/**
 * UI numbering of the filmstrip: image ids in order, with "reference" in its slot.
 * Clamps the slot, because a draft can hold an index from before a subject was removed; requests go through orderImages, which refuses.
 */
export function orderedImageIds(subjectIds: readonly string[], referenceIndex: number): string[] {
  return orderImages("reference", subjectIds, Math.max(0, Math.min(referenceIndex, subjectIds.length))).images;
}

/** Move one image a step; returns the new subject order and reference slot, or undefined past either end or for an unknown id. */
export function moveImage(subjectIds: readonly string[], referenceIndex: number, id: string, delta: number): { subjectIds: string[]; referenceIndex: number } | undefined {
  const ids = orderedImageIds(subjectIds, referenceIndex), index = ids.indexOf(id);
  const moving = ids[index], other = ids[index + delta];
  if (index < 0 || moving === undefined || other === undefined) return;
  [ids[index], ids[index + delta]] = [other, moving];
  return { subjectIds: ids.filter(item => item !== "reference"), referenceIndex: ids.indexOf("reference") };
}

/**
 * Read a stored job, generation or project input the way it was written, whatever version wrote it.
 * Missing order means subjects first; the instruction may be the legacy reenact base prompt; a missing method is the default.
 */
export function readSnapshot(record: Fields): Snapshot {
  const reenact = fieldsOf(record.reenact);
  const listLength = (value: unknown) => (Array.isArray(value) ? value.length : undefined);
  const subjectCount = listLength(record.subjects) ?? listLength(reenact.subjects) ?? (record.subjectAsset || record.subjectExtension || record.reenact ? 1 : 0);
  const referenceIndex = record.referenceIndex === undefined ? subjectCount : record.referenceIndex;
  if (typeof referenceIndex !== "number" || !Number.isInteger(referenceIndex) || referenceIndex < 0 || referenceIndex > subjectCount)
    throw Object.assign(new Error("参考图顺序无效，请重新调整图片顺序"), { status: 400 });
  // Stored records were admitted when written; their instruction is text and their method one this module named.
  const instruction = (record.instruction ?? reenact.basePrompt) as string | undefined;
  const variant = (record.variant ?? reenact.variant) as ReenactVariant | undefined;
  return { subjectCount, referenceIndex, ...(instruction !== undefined ? { instruction } : {}), ...(variant !== undefined ? { variant } : {}) };
}
