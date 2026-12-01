import test from "node:test";
import assert from "node:assert/strict";
import { CREATION_MODES, LIMITS, MODE_LABELS, VARIANT_LABELS, isCreationMode, subjectShape, acceptsVariant, admitInput, admitReference, admitSubject, parseImageDataUrl, imageFormat, imageBytes, orderImages, orderedImageIds, moveImage, referenceLabel, readSnapshot,
  admitImageDataUrl, admitSubjects, admitVariant, attachmentProblem, reverseIntent, takesSubject, isGenericStyle, admitGeneration, uploadProblem } from "../lib/creation-modes.mjs";

// A base64 data URL that decodes to exactly `bytes` bytes, without allocating the bytes themselves.
const dataUrl = bytes => "data:image/png;base64," + "A".repeat(Math.floor(bytes / 3) * 4) + ["", "AA==", "AAA="][bytes % 3];
const image = dataUrl(68);
const MB = 1024 * 1024;
const subject = (id, extra = {}) => ({ id, role: "自动", detail: "", subjectImage: image, ...extra });
const two = [subject("a"), subject("b")];
const rejects = (mode, input, options, message) => assert.throws(() => admitInput(mode, input, options), error => {
  assert.equal(error.message, message, `${mode} ${JSON.stringify(input).slice(0, 120)}`);
  assert.equal(error.status, 400);
  return true;
});
const reverse = { stage: "reverse", reference: { bytes: 68, entering: false } };
const input = { stage: "input", reference: { bytes: 68, entering: false } };
const generate = { stage: "generate", reference: { bytes: 68, entering: false } };

test("user sees the five creation paths in picker order with one name each", () => {
  assert.deepEqual(CREATION_MODES, ["style", "recreate", "reenact", "multi-reenact", "session"]);
  assert.deepEqual(Object.entries(MODE_LABELS), [["style", "提取风格"], ["recreate", "完整复刻"], ["reenact", "主体重演"], ["multi-reenact", "多图重演"], ["session", "会话创作"]]);
  assert.deepEqual(Object.entries(VARIANT_LABELS), [["template", "主体进入模板画面"], ["figure", "身材重建"]]);
  for (const mode of CREATION_MODES) assert.equal(isCreationMode(mode), true);
  // Failure branch: modes from other versions and malformed values are not paths.
  for (const value of ["body", "Style", "", undefined, null, 1]) assert.equal(isCreationMode(value), false);
  for (const stage of [reverse, input, generate]) rejects("body", {}, stage, "无效逆向模式");
});

test("user's path refuses inputs it does not take, in the path's own words", () => {
  const cases = [
    [reverse, "recreate", { reenact: { subjectImage: image } }, "完整复刻不接受主体图"],
    [reverse, "recreate", { subjectImage: image }, "完整复刻不接受主体图"],
    [reverse, "recreate", { subjects: two }, "完整复刻不接受主体图"],
    [reverse, "session", { instruction: "目标", reenact: { subjectImage: image } }, "会话创作不接受主体图"],
    [reverse, "session", { instruction: "目标", subjects: two }, "会话创作不接受主体图"],
    [reverse, "style", { sessionIds: [] }, "提取风格不接受会话输入"],
    [reverse, "reenact", { instruction: "i", reenact: { subjectImage: image }, sessionIds: [] }, "主体重演不接受会话输入"],
    [reverse, "style", { instruction: "i", reenact: { subjectImage: image, variant: "figure" } }, "生成方式无效，仅主体重演可选身材重建"],
    [reverse, "reenact", { instruction: "i", reenact: { subjectImage: image, variant: "template" } }, "生成方式无效，仅主体重演可选身材重建"],
    [reverse, "multi-reenact", { instruction: "i", reenact: { subjects: two, variant: "figure" } }, "生成方式无效，仅主体重演可选身材重建"],
    [input, "recreate", { instruction: "", subjectImage: image }, "完整复刻不接受主体图"],
    [input, "session", { instruction: "", subjects: [] }, "会话创作不接受主体图"],
    [input, "reenact", { instruction: "", subjects: two }, "主体重演不接受多张主体图"],
    [input, "style", { instruction: "", subjects: two }, "提取风格不接受多张主体图"],
    [input, "multi-reenact", { instruction: "", subjectImage: "" }, "多图重演请使用主体列表"],
    [input, "recreate", { instruction: "", sessionIds: [] }, "完整复刻不接受会话输入"],
    [input, "style", { instruction: "", variant: "figure" }, "生成方式无效，仅主体重演可选身材重建"],
    [generate, "recreate", { subjectImage: image }, "完整复刻不接受主体图"],
    [generate, "session", { subjects: two }, "会话创作不接受主体图"],
    [generate, "reenact", { subjectImage: image, subjects: two }, "主体重演不接受多张主体图"],
    [generate, "multi-reenact", { subjects: two, subjectImage: image }, "多图重演请使用主体列表"],
    [generate, "reenact", { subjectImage: image, edit: {} }, "主体重演不支持原图编辑"],
    [generate, "multi-reenact", { subjects: two, edit: {} }, "多图重演不支持原图编辑"],
  ];
  for (const [options, mode, value, message] of cases) rejects(mode, value, options, message);
  // Success branch: clearing a subject that a path never took, a 身材重建 reenact, and 原图编辑 on 完整复刻 are accepted.
  assert.equal(admitInput("recreate", { instruction: "", subjectImage: "" }, input).subjectCount, 0);
  assert.equal(admitInput("reenact", { instruction: "i", reenact: { subjectImage: image, variant: "figure" } }, reverse).variant, "figure");
  assert.equal(admitInput("recreate", { edit: { changes: [] } }, generate).shape, "none");
  // Stray top-level fields that a subject path never reads stay ignored on reverse.
  assert.equal(admitInput("reenact", { instruction: "i", subjectImage: "x", reenact: { subjectImage: image } }, reverse).subjectImage, image);
});

test("user's reverse names the one missing input the path requires", () => {
  const cases = [
    ["reenact", { instruction: "重演" }, "主体重演需要主体图"],
    ["reenact", { reenact: { subjectImage: "" }, instruction: "重演" }, "主体重演需要主体图"],
    ["reenact", { reenact: { subjectImage: image } }, "主体重演需要任务指令"],
    ["style", { instruction: "迁移", reenact: {} }, "提取风格需要主体图"],
    ["style", { reenact: { subjectImage: image, basePrompt: "  " } }, "提取风格需要任务指令"],
    ["session", { instruction: " " }, "会话创作需要任务指令"],
    ["multi-reenact", { instruction: "融合" }, "多图重演需要 2–6 张主体图"],
    ["multi-reenact", { reenact: { subjects: two.slice(0, 1), basePrompt: "融合" } }, "多图重演需要 2–6 张主体图"],
    ["multi-reenact", { reenact: { subjects: Array.from({ length: 7 }, (_, i) => subject(String(i))), basePrompt: "融合" } }, "多图重演需要 2–6 张主体图"],
    ["multi-reenact", { reenact: { subjects: two } }, "多图重演需要任务指令"],
    ["recreate", { instruction: null }, "任务指令必须是文本"],
    ["style", { instruction: 3 }, "任务指令必须是文本"],
    ["recreate", { instruction: "x".repeat(LIMITS.instruction + 1) }, "任务指令最多 20000 字符"],
  ];
  for (const [mode, value, message] of cases) rejects(mode, value, reverse, message);
  // Success branch: 完整复刻 and generic 提取风格 need neither subject nor instruction; the legacy basePrompt still counts.
  assert.equal(admitInput("recreate", {}, reverse).instruction, undefined);
  assert.equal(admitInput("style", {}, reverse).shape, "none");
  assert.equal(admitInput("recreate", { instruction: "x".repeat(LIMITS.instruction) }, reverse).instruction.length, LIMITS.instruction);
  assert.equal(admitInput("reenact", { reenact: { subjectImage: image, basePrompt: " 重演 " } }, reverse).instruction, "重演");
  // Saved inputs are drafts: nothing is required, but the instruction must be text and multi drafts may hold 0–6 subjects.
  rejects("recreate", {}, input, "任务指令必须是文本");
  rejects("multi-reenact", { instruction: "", subjects: Array.from({ length: 7 }, (_, i) => subject(String(i))) }, input, "多图重演需要 2–6 张主体图");
  assert.equal(admitInput("multi-reenact", { instruction: "" }, input).subjectCount, 0);
  assert.equal(admitInput("reenact", { instruction: " 草稿 " }, input).instruction, " 草稿 ");
  // Generation needs the subjects its prompt was made with.
  rejects("reenact", {}, generate, "主体重演需要主体图");
  rejects("multi-reenact", { subjects: two.slice(0, 1) }, generate, "多图重演需要 2–6 张主体图");
});

test("user's subject list reports each invalid entry on its own", () => {
  const cases = [
    [[subject("a"), subject("a")], "主体编号无效或重复"],
    [[subject("a"), subject("../b")], "主体编号无效或重复"],
    [[subject("a"), null], "主体编号无效或重复"],
    [[subject("a"), subject("b", { role: "unknown" })], "主体职责无效"],
    [[subject("a"), subject("b", { detail: 3 })], "补充要求必须是文本"],
    [[subject("a"), subject("b", { detail: "x".repeat(LIMITS.detail + 1) })], "补充要求最多 2000 字符"],
    [[subject("a"), subject("b", { subjectImage: 3 })], "主体图片无效"],
  ];
  for (const [subjects, message] of cases) rejects("multi-reenact", { reenact: { subjects, basePrompt: "融合" } }, reverse, message);
  // Success branch: every role and a 2000-character detail are accepted, and details are trimmed.
  const six = LIMITS.roles.map((role, index) => subject(String(index), { role, detail: index ? "" : ` ${"x".repeat(LIMITS.detail - 2)} ` }));
  const admitted = admitInput("multi-reenact", { reenact: { subjects: six, basePrompt: "融合" } }, reverse);
  assert.deepEqual(admitted.subjects.map(item => item.role), LIMITS.roles);
  assert.equal(admitted.subjects[0].detail, "x".repeat(LIMITS.detail - 2));
  assert.equal(admitted.shape, "many");
  assert.equal(admitted.subjectCount, 6);
});

test("user's images stay within one set of size limits, each reported on its own", () => {
  const atSubject = dataUrl(LIMITS.subjectBytes), overSubject = dataUrl(LIMITS.subjectBytes + 1);
  assert.equal(LIMITS.subjectBytes, 2 * MB);
  assert.equal(LIMITS.referenceBytes, 4 * MB);
  assert.equal(LIMITS.totalBytes, 16 * MB);
  // Subjects: exactly 2 MB passes, one byte more is refused, on every subject path and stage.
  assert.equal(admitInput("reenact", { instruction: "i", reenact: { subjectImage: atSubject } }, reverse).subjectCount, 1);
  rejects("reenact", { instruction: "i", reenact: { subjectImage: overSubject } }, reverse, "主体图最多 2 MB，请压缩后重试");
  rejects("style", { instruction: "", subjectImage: overSubject }, input, "主体图最多 2 MB，请压缩后重试");
  rejects("multi-reenact", { subjects: [subject("a"), subject("b", { subjectImage: overSubject })] }, generate, "主体图最多 2 MB，请压缩后重试");
  // Reference: checked only when it enters; exactly 4 MB passes.
  const entering = bytes => ({ stage: "reverse", reference: { bytes, entering: true } });
  assert.equal(admitInput("recreate", {}, entering(LIMITS.referenceBytes)).shape, "none");
  rejects("recreate", {}, entering(LIMITS.referenceBytes + 1), "参考图最多 4 MB，请压缩后重试");
  rejects("style", { instruction: "" }, { stage: "input", reference: { bytes: LIMITS.referenceBytes + 1, entering: true } }, "参考图最多 4 MB，请压缩后重试");
  // A new project has no path yet; the same rule applies on its own.
  assert.doesNotThrow(() => admitReference(LIMITS.referenceBytes));
  assert.throws(() => admitReference(LIMITS.referenceBytes + 1), { message: "参考图最多 4 MB，请压缩后重试", status: 400 });
  // A lone subject, as the extension checks it before a generation, follows the same rule.
  assert.doesNotThrow(() => admitSubject(LIMITS.subjectBytes));
  assert.throws(() => admitSubject(LIMITS.subjectBytes + 1), { message: "主体图最多 2 MB，请压缩后重试", status: 400 });
  // Failure branch reversed: a stored reference over 4 MB is never rechecked.
  assert.equal(admitInput("reenact", { instruction: "i", reenact: { subjectImage: image } }, { stage: "reverse", reference: { bytes: 5 * MB, entering: false } }).subjectCount, 1);
  // Total: a 4 MB reference with six 2 MB subjects is exactly 16 MB; a larger stored reference tips it over.
  const six = Array.from({ length: 6 }, (_, i) => subject(String(i), { subjectImage: atSubject }));
  assert.equal(admitInput("multi-reenact", { subjects: six }, { stage: "generate", reference: { bytes: LIMITS.referenceBytes, entering: false } }).subjectCount, 6);
  rejects("multi-reenact", { subjects: six }, { stage: "generate", reference: { bytes: LIMITS.referenceBytes + 1, entering: false } }, "全部图片合计最多 16 MB，请压缩后重试");
});

test("user's image order is reference first for new inputs and refused when out of range", () => {
  assert.equal(admitInput("reenact", { instruction: "i", reenact: { subjectImage: image } }, reverse).referenceIndex, 0);
  assert.equal(admitInput("reenact", { instruction: "i", reenact: { subjectImage: image }, referenceIndex: 1 }, reverse).referenceIndex, 1);
  assert.equal(admitInput("multi-reenact", { instruction: "", subjects: two, referenceIndex: 2 }, input).referenceIndex, 2);
  for (const referenceIndex of [-1, 2, null, "0", 0.5])
    rejects("reenact", { instruction: "i", reenact: { subjectImage: image }, referenceIndex }, reverse, "参考图顺序无效，请重新调整图片顺序");
  // A reenact draft without a subject has only the reference to order.
  rejects("reenact", { instruction: "", referenceIndex: 1 }, input, "参考图顺序无效，请重新调整图片顺序");
});

test("user's subject shape and generation method follow the path", () => {
  assert.deepEqual(CREATION_MODES.map(mode => [subjectShape(mode, false), subjectShape(mode, true)]),
    [["none", "one"], ["none", "none"], ["one", "one"], ["many", "many"], ["none", "none"]]);
  assert.equal(subjectShape("body", true), "none");
  assert.equal(acceptsVariant("reenact", undefined), true);
  assert.equal(acceptsVariant("reenact", "figure"), true);
  for (const [mode, variant] of [["style", "figure"], ["multi-reenact", "figure"], ["reenact", "template"], ["reenact", "body"], ["reenact", 1]])
    assert.equal(acceptsVariant(mode, variant), false, `${variant} in ${mode}`);
});

test("user's attached images are numbered in the accepted order", () => {
  assert.deepEqual(orderImages("ref", ["a", "b"], 0), { images: ["ref", "a", "b"], referenceIndex: 0, subjectNumbers: [2, 3] });
  assert.deepEqual(orderImages("ref", ["a", "b"], 1), { images: ["a", "ref", "b"], referenceIndex: 1, subjectNumbers: [1, 3] });
  // Records without an order keep the legacy subject-first order.
  assert.deepEqual(orderImages("ref", ["a"]), { images: ["a", "ref"], referenceIndex: 1, subjectNumbers: [1] });
  // Text-only requests attach only what exists.
  assert.deepEqual(orderImages(undefined, [], 0), { images: [], referenceIndex: 0, subjectNumbers: [] });
  // Failure branch: an order that does not fit the images is refused rather than clamped.
  for (const index of [-1, 3, 1.5, null]) assert.throws(() => orderImages("ref", ["a", "b"], index), /参考图顺序无效，请重新调整图片顺序/);
});

test("user's older records keep their original interpretation", () => {
  // Jobs, generations and saved inputs from before image order was stored put subjects first.
  assert.equal(readSnapshot({ mode: "reenact", reenact: { basePrompt: "旧" } }).referenceIndex, 1);
  assert.equal(readSnapshot({ reenact: { subjects: two } }).referenceIndex, 2);
  assert.equal(readSnapshot({ subjects: two }).subjectCount, 2);
  assert.equal(readSnapshot({ subjectAsset: "a.png" }).referenceIndex, 1);
  assert.equal(readSnapshot({ subjectExtension: "png" }).subjectCount, 1);
  assert.equal(readSnapshot({ mode: "recreate" }).referenceIndex, 0);
  assert.equal(readSnapshot({ subjectAsset: "a.png", referenceIndex: 0 }).referenceIndex, 0);
  // The instruction was once stored as the reenact base prompt; a missing method is the default.
  assert.equal(readSnapshot({ reenact: { basePrompt: "旧" } }).instruction, "旧");
  assert.equal(readSnapshot({ instruction: "", reenact: { basePrompt: "旧" } }).instruction, "");
  assert.equal(readSnapshot({}).instruction, undefined);
  assert.equal(readSnapshot({ reenact: { variant: "figure" } }).variant, "figure");
  assert.equal(readSnapshot({ variant: "figure" }).variant, "figure");
  assert.equal(readSnapshot({ reenact: {} }).variant, undefined);
  // Failure branch: a stored order that no longer fits its images is refused.
  assert.throws(() => readSnapshot({ subjectAsset: "a.png", referenceIndex: 2 }), /参考图顺序无效/);
});

test("user sees the reference image named for its role on each path, on both ends", () => {
  // Given each path, When the reference image is labelled, Then the reenact paths call it a template and the others a reference.
  assert.deepEqual(CREATION_MODES.map(referenceLabel), ["参考图", "参考图", "参考模板", "参考模板", "参考图"]);
  // Failure branch: a mode this version does not know falls back to the plain name.
  assert.equal(referenceLabel("body"), "参考图");
});

test("user moving images across the reference keeps each subject and supports every reference position", () => {
  // Given two subjects after the reference, When the user moves images one step at a time, Then every order is reachable.
  let subjects = ["person", "cup"], referenceIndex = 0;
  for (const [id, delta, expected] of [
    ["reference", 1, ["person", "reference", "cup"]],
    ["cup", -1, ["person", "cup", "reference"]],
    ["person", 1, ["cup", "person", "reference"]],
    ["reference", -1, ["cup", "reference", "person"]],
  ]) {
    const moved = moveImage(subjects, referenceIndex, id, delta);
    subjects = moved.subjectIds; referenceIndex = moved.referenceIndex;
    assert.deepEqual(orderedImageIds(subjects, referenceIndex), expected);
  }
  // Failure branch: a move past either end, or of an unknown image, changes nothing.
  assert.equal(moveImage(subjects, referenceIndex, "cup", -1), undefined);
  assert.equal(moveImage(subjects, referenceIndex, "person", 1), undefined);
  assert.equal(moveImage(subjects, referenceIndex, "missing", 1), undefined);
  assert.deepEqual(orderedImageIds([], 0), ["reference"]);
  // A draft can hold an order from before its subject was removed; the screen still numbers the reference.
  assert.deepEqual(orderedImageIds([], 1), ["reference"]);
});

test("user's images are read as PNG, JPEG or WebP data URLs sized by their decoded bytes", () => {
  // Given an image data URL, When the extension or the local service reads it, Then format and decoded size come from one place.
  assert.deepEqual(parseImageDataUrl("data:image/webp;base64,AAAA"), { format: "webp", data: "AAAA" });
  for (const bytes of [1, 2, 3, LIMITS.referenceBytes + 1]) assert.equal(imageBytes(dataUrl(bytes)), bytes);
  assert.equal(imageFormat("data:image/jpeg;base64,AA AA"), "jpeg");
  // The size comes from the length alone, so an oversized string is measured without scanning its data;
  // whether the data is well-formed is parseImageDataUrl's answer.
  const oversized = "data:image/png;base64," + "A!A=".repeat(Math.ceil(LIMITS.referenceBytes / 3) + 1);
  assert.ok(imageBytes(oversized) > LIMITS.referenceBytes);
  assert.equal(parseImageDataUrl(oversized), undefined);
  // Failure branch: other formats, encodings, unpadded base64 and types are not images and size to zero.
  for (const value of ["data:image/gif;base64,AAAA", "data:image/png;base64,AA AA", "data:image/png;base64,abc", "data:image/png;base64,AAAAA", "data:image/png,AAAA", "https://example.com/a.png", undefined, 1]) {
    assert.equal(parseImageDataUrl(value), undefined);
    assert.equal(imageBytes(value), 0);
    if (!String(value).startsWith("data:image/png;base64,")) assert.equal(imageFormat(value), undefined);
  }
});

test("user's subject list is judged by one rule wherever it is checked, drafts included", () => {
  // Given a subject list, When the extension checks it before a generation or the local service admits it, Then one rule answers in the same words.
  assert.deepEqual(admitSubjects([subject("a"), subject("b", { detail: " 保留 ", extra: true })]),
    [{ id: "a", role: "自动", detail: "", subjectImage: image }, { id: "b", role: "自动", detail: "保留", subjectImage: image }]);
  const cases = [
    [null, "多图重演需要 2–6 张主体图"],
    [[subject("a")], "多图重演需要 2–6 张主体图"],
    [Array.from({ length: 7 }, (_, i) => subject(String(i))), "多图重演需要 2–6 张主体图"],
    [[subject("a"), subject("a")], "主体编号无效或重复"],
    [[subject("a"), subject("b", { role: "invalid" })], "主体职责无效"],
    [[subject("a"), subject("b", { subjectImage: "file:///private/image.png" })], "仅支持 PNG、JPEG、WebP 图片"],
    [[subject("a"), subject("b", { subjectImage: "data:image/png;base64,abc" })], "图片编码无效，请重新上传"],
    [[subject("a"), subject("b", { subjectImage: dataUrl(LIMITS.subjectBytes + 1) })], "主体图最多 2 MB，请压缩后重试"],
  ];
  for (const [subjects, message] of cases) {
    assert.throws(() => admitSubjects(subjects), { message, status: 400 });
    rejects("multi-reenact", { reenact: { subjects, basePrompt: "融合" } }, reverse, message);
    rejects("multi-reenact", { subjects }, generate, message);
  }
  // A single subject image follows the same image rules.
  rejects("reenact", { instruction: "i", reenact: { subjectImage: "data:image/gif;base64,AAAA" } }, reverse, "仅支持 PNG、JPEG、WebP 图片");
  rejects("style", { instruction: "", subjectImage: "data:image/png;base64,AAAAA" }, input, "图片编码无效，请重新上传");
  // A draft kept in the extension may hold fewer subjects and entries still waiting for their image.
  assert.equal(admitSubjects([subject("a", { subjectImage: "" })], { min: 0, pending: true }).length, 1);
  assert.deepEqual(admitSubjects([], { min: 0, pending: true }), []);
  // Failure branch: an input saved to the local service cannot hold an entry without its image.
  assert.throws(() => admitSubjects([subject("a", { subjectImage: "" })], { min: 0 }), { message: "仅支持 PNG、JPEG、WebP 图片" });
  rejects("multi-reenact", { instruction: "", subjects: [subject("a", { subjectImage: "" })] }, input, "仅支持 PNG、JPEG、WebP 图片");
});

test("user's image is read as a data URL in the same words by the extension and the local service", () => {
  // Given an image the user sends, When it is admitted, Then its format and base64 text come back.
  assert.deepEqual(admitImageDataUrl("data:image/jpeg;base64,AAAA"), { format: "jpeg", data: "AAAA" });
  // Failure branch: another format and a broken encoding are named apart.
  for (const value of ["data:image/gif;base64,AAAA", "https://example.com/a.png", "", undefined, 1])
    assert.throws(() => admitImageDataUrl(value), { message: "仅支持 PNG、JPEG、WebP 图片", status: 400 });
  for (const value of ["data:image/png;base64,abc", "data:image/png;base64,AA AA", "data:image/webp;base64,"])
    assert.throws(() => admitImageDataUrl(value), { message: "图片编码无效，请重新上传", status: 400 });
});

test("user's path decides whether it takes a subject and whether its prompt can generate", () => {
  // Given each path, Then 完整复刻 and 会话创作 take no subject and the others may.
  assert.deepEqual(CREATION_MODES.map(takesSubject), [true, false, true, true, false]);
  assert.equal(takesSubject("body"), false);
  // A 提取风格 prompt made without a subject is generic: it can be copied, not generated.
  assert.deepEqual(CREATION_MODES.map(mode => isGenericStyle(mode, false)), [true, false, false, false, false]);
  assert.equal(isGenericStyle("style", true), false);
  assert.throws(() => admitGeneration("style", false), { message: "通用风格需要先补充主体图并重新逆向，才能生成图片", status: 400 });
  for (const mode of CREATION_MODES) assert.doesNotThrow(() => admitGeneration(mode, true));
});

test("user's reverse is analysed with the intent of its path, subject and generation method", () => {
  // Given each path with and without a subject, When the Agent is briefed, Then one intent names how the images are read.
  assert.deepEqual(CREATION_MODES.map(mode => [reverseIntent(mode), reverseIntent(mode, { hasSubject: true })]),
    [["style", "paired"], ["recreate", "recreate"], ["reenact", "reenact"], ["multi", "multi"], ["session", "session"]]);
  assert.equal(reverseIntent("reenact", { hasSubject: true, variant: "figure" }), "figure");
  // A frozen task's method is refused by the same rule a request is.
  assert.doesNotThrow(() => admitVariant("reenact", "figure"));
  assert.throws(() => admitVariant("multi-reenact", "figure"), { message: "生成方式无效，仅主体重演可选身材重建", status: 400 });
  assert.throws(() => reverseIntent("body"), { message: "无效逆向模式" });
});

test("user's generation attachments are checked again by every channel in one set of words", () => {
  // Given what a generation attaches, When a channel runs it, Then each path's attachments are accepted.
  const ok = [
    ["session", { reference: true }],
    ["recreate", { reference: false }],
    ["recreate", { reference: true }],
    ["reenact", { reference: true, subject: true }],
    ["multi-reenact", { reference: true, subjectPaths: ["a", "b"], subjects: two }],
  ];
  for (const [mode, attached] of ok) assert.equal(attachmentProblem(mode, attached), undefined, mode);
  // Failure branch: each wrong attachment is named.
  const problems = [
    ["session", { reference: false }, "会话创作需要一张风格参考图，不接受主体图"],
    ["session", { reference: true, subject: true }, "会话创作需要一张风格参考图，不接受主体图"],
    ["recreate", { reference: true, subjects: two }, "完整复刻不接受主体图"],
    ["recreate", { reference: true, subjectPaths: ["a"] }, "完整复刻不接受主体图"],
    ["multi-reenact", { reference: false, subjectPaths: ["a", "b"], subjects: two }, "多图任务缺少主体图快照"],
    ["multi-reenact", { reference: true, subjectPaths: ["a"], subjects: two }, "多图任务缺少主体图快照"],
    ["multi-reenact", { reference: true, subjectPaths: Array(7).fill("a"), subjects: Array(7).fill(two[0]) }, "多图任务缺少主体图快照"],
  ];
  for (const [mode, attached, message] of problems) assert.equal(attachmentProblem(mode, attached), message, `${mode} ${JSON.stringify(attached)}`);
});

test("user picking a file to upload is refused with one message for a wrong format or over 20 MB, wherever they upload it", () => {
  // Given files of another format, without a type, or one byte over the upload limit.
  for (const file of [{ type: "image/gif", size: 1 }, { type: "", size: 1 }, { type: "image/png", size: LIMITS.uploadBytes + 1 }])
    // Then each is refused with the same message.
    assert.equal(uploadProblem(file), "请上传不超过 20 MB 的 PNG、JPEG 或 WebP 图片");
  // And PNG, JPEG and WebP up to the limit are accepted before compression.
  for (const type of ["image/png", "image/jpeg", "image/webp"]) assert.equal(uploadProblem({ type, size: LIMITS.uploadBytes }), "");
  assert.equal(LIMITS.uploadBytes, 20 * 1024 * 1024);
});
