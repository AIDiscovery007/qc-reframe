// 创作路径 Creation Mode：五条路径各自接受哪些输入、上限、图序，以及旧记录缺字段时的解释。
// UI、扩展后台、本机服务与合成预览共用这一份规则；本文件只做纯计算，不依赖 Node 或浏览器 API，也不导入其他文件（预览把它整份嵌入脚本）。
// 图片的 data URL 格式在此识别、按 base64 长度计算字节数；文件头由解码方（bridge/http.mjs decodeImage）检查。

export const CREATION_MODES = Object.freeze(["style", "recreate", "reenact", "multi-reenact", "session"]);

const MB = 1024 * 1024;
export const LIMITS = Object.freeze({
  referenceBytes: 4 * MB,
  subjectBytes: 2 * MB,
  totalBytes: 16 * MB,
  subjects: Object.freeze({ min: 2, max: 6 }),
  sessions: 5,
  instruction: 20000,
  detail: 2000,
  roles: Object.freeze(["自动", "人物", "物品", "服饰", "场景", "细节"]),
});

/** 用户可见的路径名，按选择器顺序。 */
export const MODE_LABELS = Object.freeze({ style: "提取风格", recreate: "完整复刻", reenact: "主体重演", "multi-reenact": "多图重演", session: "会话创作" });
/** 主体重演的生成方式，缺省在前；记录里只保存 figure。 */
export const VARIANT_LABELS = Object.freeze({ template: "主体进入模板画面", figure: "身材重建" });

// 每条路径的主体形态：none 不接受主体，optional 可选一张，one 需要一张，many 需要一组；只有会话创作接受会话。
const SUBJECTS = { style: "optional", recreate: "none", reenact: "one", "multi-reenact": "many", session: "none" };

const fail = message => Object.assign(new Error(message), { status: 400 });
const sent = value => value !== undefined;
const IMAGE_HEADER = /^data:image\/(png|jpeg|webp);base64,/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const SUBJECT_ID = /^[\w-]{1,100}$/;

/** The format a data URL declares in its header (PNG, JPEG or WebP), without looking at its data; undefined otherwise. */
export function imageFormat(value) {
  return typeof value === "string" ? IMAGE_HEADER.exec(value)?.[1] : undefined;
}

/**
 * Decoded size from the length of a padded base64 data URL, without scanning or decoding the data,
 * so callers can refuse an oversized image before parsing it; 0 when the header or the length is not an image's.
 */
export function imageBytes(value) {
  const format = imageFormat(value);
  const length = format ? value.length - `data:image/${format};base64,`.length : 0;
  return length > 0 && length % 4 === 0 ? length / 4 * 3 - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0) : 0;
}

/** A PNG, JPEG or WebP image as a padded base64 data URL: its format and base64 text, or undefined for anything else. */
export function parseImageDataUrl(value) {
  if (!imageBytes(value)) return undefined;
  const format = imageFormat(value), data = value.slice(`data:image/${format};base64,`.length);
  return BASE64.test(data) ? { format, data } : undefined;
}

/** Records of a mode this version does not know (left by a rollback or a newer version) stay on disk untouched; callers skip them. */
export const isCreationMode = value => typeof value === "string" && Object.hasOwn(SUBJECTS, value);

/** 本次输入的主体形态：提取风格带主体时为一张，其余路径固定。 */
export function subjectShape(mode, hasSubject) {
  const kind = isCreationMode(mode) ? SUBJECTS[mode] : "none";
  return kind === "optional" ? (hasSubject ? "one" : "none") : kind;
}

/** A reference entering storage (new project, replaced reference, start without a project) is at most 4 MB; stored ones are never rechecked. */
export function admitReference(bytes) {
  if (bytes > LIMITS.referenceBytes) throw fail("参考图最多 4 MB，请压缩后重试");
}

/** Every subject image is at most 2 MB, alone or in a list. */
export function admitSubject(bytes) {
  if (bytes > LIMITS.subjectBytes) throw fail("主体图最多 2 MB，请压缩后重试");
}

/** 参考图的称呼：主体进入其画面的路径称参考模板，其余称参考图。 */
export const referenceLabel = mode => mode === "reenact" || mode === "multi-reenact" ? "参考模板" : "参考图";

/** 生成方式只属于主体重演；缺省为主体进入模板画面。 */
export const acceptsVariant = (mode, value) => value === undefined || (value === "figure" && mode === "reenact");

// Each stage receives its own request shape; read the fields this module rules on.
function requestFields(stage, body) {
  if (stage === "reverse") return {
    instruction: body.instruction ?? body.reenact?.basePrompt, instructionNull: body.instruction === null,
    subjectImage: body.reenact?.subjectImage, subjects: body.reenact?.subjects, variant: body.reenact?.variant,
    hasSubject: sent(body.reenact), offersSubject: sent(body.reenact) || sent(body.subjectImage) || sent(body.subjects),
    offersSessions: sent(body.sessionIds), offersSingle: false, offersMany: false, offersEdit: false,
  };
  if (stage === "input") {
    const subjectImage = body.subjectImage === "" ? undefined : body.subjectImage;
    return {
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
  throw new Error(`未知受理阶段：${stage}`);
}

/**
 * Admit one request for a path at a stage, before anything is stored or any Agent runs.
 * - stage "input": a saved draft (POST /projects/:id/input); nothing is required, the instruction is kept as typed.
 * - stage "reverse": a reverse request (POST /jobs); legacy `reenact.basePrompt` counts as the instruction, which is trimmed.
 * - stage "generate": the effective inputs of a generation, with stored subjects filled in by the caller where the path uses them.
 * `reference.entering` is true only when the reference is new to the project; stored references are not rechecked.
 * Throws `Error` with `status: 400` and one message per rule. Returns the normalized fields.
 */
export function admitInput(mode, body, { stage, reference = { bytes: 0, entering: false } } = {}) {
  if (!isCreationMode(mode)) throw fail("无效逆向模式");
  const label = MODE_LABELS[mode], kind = SUBJECTS[mode];
  const fields = requestFields(stage, body ?? {});
  const shape = subjectShape(mode, fields.hasSubject);

  if (kind === "none" && fields.offersSubject) throw fail(`${label}不接受主体图`);
  if ((kind === "one" || kind === "optional") && fields.offersMany) throw fail(`${label}不接受多张主体图`);
  if (kind === "many" && fields.offersSingle) throw fail("多图重演请使用主体列表");
  if (mode !== "session" && fields.offersSessions) throw fail(`${label}不接受会话输入`);
  if (mode !== "recreate" && fields.offersEdit) throw fail(`${label}不支持原图编辑`);
  if (!acceptsVariant(mode, fields.variant)) throw fail("生成方式无效，仅主体重演可选身材重建");

  let { instruction } = fields;
  if (fields.instructionNull || (fields.instructionRequired || sent(instruction)) && typeof instruction !== "string") throw fail("任务指令必须是文本");
  if (instruction?.length > LIMITS.instruction) throw fail(`任务指令最多 ${LIMITS.instruction} 字符`);
  if (stage === "reverse") instruction = instruction?.trim();

  let subjectImage, subjects;
  if (shape === "many") {
    subjects = fields.subjects ?? (fields.draft ? [] : undefined);
    if (!Array.isArray(subjects) || subjects.length < (fields.draft ? 0 : LIMITS.subjects.min) || subjects.length > LIMITS.subjects.max)
      throw fail(`多图重演需要 ${LIMITS.subjects.min}–${LIMITS.subjects.max} 张主体图`);
  } else if (shape === "one") {
    subjectImage = fields.subjectImage === "" ? undefined : fields.subjectImage;
    if (subjectImage === undefined && !fields.draft) throw fail(`${label}需要主体图`);
  }
  if (stage === "reverse" && (shape !== "none" || mode === "session") && !instruction) throw fail(`${label}需要任务指令`);

  const ids = new Set();
  for (const item of subjects ?? []) {
    if (!item || typeof item.id !== "string" || !SUBJECT_ID.test(item.id) || ids.has(item.id)) throw fail("主体编号无效或重复");
    ids.add(item.id);
    if (!LIMITS.roles.includes(item.role)) throw fail("主体职责无效");
    if (typeof item.detail !== "string") throw fail("补充要求必须是文本");
    if (item.detail.length > LIMITS.detail) throw fail(`补充要求最多 ${LIMITS.detail} 字符`);
  }
  const images = subjects ? subjects.map(item => item.subjectImage) : subjectImage !== undefined ? [subjectImage] : [];
  if (images.some(value => typeof value !== "string")) throw fail("主体图片无效");

  if (reference.entering) admitReference(reference.bytes);
  const sizes = images.map(imageBytes);
  sizes.forEach(admitSubject);
  if (sizes.reduce((total, bytes) => total + bytes, reference.bytes) > LIMITS.totalBytes) throw fail("全部图片合计最多 16 MB，请压缩后重试");

  const subjectCount = images.length;
  const referenceIndex = body?.referenceIndex === undefined ? 0 : body.referenceIndex;
  if (!Number.isInteger(referenceIndex) || referenceIndex < 0 || referenceIndex > subjectCount) throw fail("参考图顺序无效，请重新调整图片顺序");
  return {
    mode, shape, subjectCount, referenceIndex,
    ...(instruction !== undefined ? { instruction } : {}),
    ...(subjectImage !== undefined ? { subjectImage } : {}),
    ...(subjects ? { subjects: subjects.map(({ id, role, detail, subjectImage }) => ({ id, role, detail: detail.trim(), subjectImage })) } : {}),
    ...(fields.variant ? { variant: fields.variant } : {}),
  };
}

/**
 * Number the attached images: the reference goes at `referenceIndex` among the subjects.
 * A missing index is the legacy subject-first order. An index that does not fit is refused, never clamped.
 */
export function orderImages(reference, subjects, referenceIndex = subjects.length) {
  if (!Number.isInteger(referenceIndex) || referenceIndex < 0 || referenceIndex > subjects.length) throw fail("参考图顺序无效，请重新调整图片顺序");
  const images = [...subjects];
  if (reference) images.splice(referenceIndex, 0, reference);
  return { images, referenceIndex, subjectNumbers: subjects.map((_, index) => index + 1 + Number(index >= referenceIndex)) };
}

/**
 * UI numbering of the filmstrip: image ids in order, with "reference" in its slot.
 * Clamps the slot, because a draft can hold an index from before a subject was removed; requests go through orderImages, which refuses.
 */
export function orderedImageIds(subjectIds, referenceIndex) {
  return orderImages("reference", subjectIds, Math.max(0, Math.min(referenceIndex, subjectIds.length))).images;
}

/** Move one image a step; returns the new subject order and reference slot, or undefined past either end or for an unknown id. */
export function moveImage(subjectIds, referenceIndex, id, delta) {
  const ids = orderedImageIds(subjectIds, referenceIndex), index = ids.indexOf(id);
  if (index < 0 || index + delta < 0 || index + delta >= ids.length) return;
  [ids[index], ids[index + delta]] = [ids[index + delta], ids[index]];
  return { subjectIds: ids.filter(item => item !== "reference"), referenceIndex: ids.indexOf("reference") };
}

/**
 * Read a stored job, generation or project input the way it was written, whatever version wrote it.
 * Missing order means subjects first; the instruction may be the legacy reenact base prompt; a missing method is the default.
 */
export function readSnapshot(record) {
  const subjectCount = record.subjects?.length ?? record.reenact?.subjects?.length ?? (record.subjectAsset || record.subjectExtension || record.reenact ? 1 : 0);
  const referenceIndex = record.referenceIndex === undefined ? subjectCount : record.referenceIndex;
  if (!Number.isInteger(referenceIndex) || referenceIndex < 0 || referenceIndex > subjectCount)
    throw Object.assign(new Error("参考图顺序无效，请重新调整图片顺序"), { status: 400 });
  const instruction = record.instruction ?? record.reenact?.basePrompt;
  const variant = record.variant ?? record.reenact?.variant;
  return { subjectCount, referenceIndex, ...(instruction !== undefined ? { instruction } : {}), ...(variant !== undefined ? { variant } : {}) };
}
