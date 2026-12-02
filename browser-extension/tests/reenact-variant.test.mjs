import test from "node:test";
import assert from "node:assert/strict";
import { adaptDefaultInstruction, defaultInstructions, numberedDefaultInstruction } from "../lib/task-instruction.ts";
import { createInputWriter, emptyCreationState, resolveCreation } from "../lib/creation-context.ts";
import { deriveReverseAction } from "../lib/reverse-action.ts";
import { VARIANT_LABELS } from "../lib/creation-modes.mjs";
import { agentInput } from "../bridge/agent.mjs";

const subject = "data:image/png;base64,c3ViamVjdA==";
const resolve = (input, { job, reference, mode = "reenact" } = {}) => resolveCreation(emptyCreationState,
  { projectId: "A", image: "data:image/png;base64,cmVm", inputs: input && { [mode]: input }, inputVersions: job && { [mode]: job.id } },
  { id: "A", jobs: job ? [job] : [] }, job && reference ? { [job.id]: reference } : {}, mode, defaultInstructions[mode]);
const action = (context) => deriveReverseAction({ mode: "reenact", context, hasSelection: true, subjectUnavailable: false,
  blocked: false, generationBlocked: false, promptEditing: false, sizeValid: true });

test("user sees 身材重建 offered beside 主体进入模板画面 for subject reenactment", () => {
  // Given the reenact path, When its generation methods are listed, Then the unchanged default comes first and 身材重建 is the added choice.
  assert.deepEqual(Object.entries(VARIANT_LABELS), [["template", "主体进入模板画面"], ["figure", "身材重建"]]);
});

test("user switching to 身材重建 gets a default instruction that takes style and appearance from the subject, whatever the subject is", () => {
  // Given an unedited reenact default, When the user switches to 身材重建, Then the default names the subject as the source of form, appearance and style.
  const figure = numberedDefaultInstruction("reenact", 1, 0, "figure");
  assert.match(figure, /图 2（主体图）提供主体身份、外形比例、外观与画风/);
  // Then the wording fits any subject rather than only people.
  assert.doesNotMatch(figure, /体型|服饰/);
  assert.match(figure, /图 1（参考图）提供构图、姿态与关系/);
  assert.equal(adaptDefaultInstruction(numberedDefaultInstruction("reenact", 1, 0), "reenact", 1, 0, "figure"), figure);
  assert.equal(adaptDefaultInstruction(figure, "reenact", 1, 1, "figure"), numberedDefaultInstruction("reenact", 1, 1, "figure"));
  // When the user switches back, Then the original default returns unchanged.
  assert.equal(adaptDefaultInstruction(figure, "reenact", 1, 0), numberedDefaultInstruction("reenact", 1, 0));
  assert.equal(numberedDefaultInstruction("reenact", 1, 0), numberedDefaultInstruction("reenact", 1, 0, "template"));
  // Failure branch: an edited instruction is the user's own text and never swaps.
  assert.equal(adaptDefaultInstruction("保留主体的蓝色外套", "reenact", 1, 0, "figure"), "保留主体的蓝色外套");
});

test("user's default 主体重演 instruction names the template's art style and wearables, and an unedited old default adapts to it", () => {
  // Given the default method with the subject as image 2 and the reference as image 1.
  const text = numberedDefaultInstruction("reenact", 1, 0);
  // Then the instruction gives the subject's identity and lists the template's art style and what the subject wears and holds.
  assert.equal(text, "以图 2（主体图）提供主体身份，以图 1（参考图）提供画风、穿戴与手持物、构图、姿态与关系，生成风格转换与主体重演提示词。");
  // When an input still holds the old unedited default, Then it shows the new default for the current order and method.
  const old = "以图 2（主体图）提供主体身份，以图 1（参考图）提供风格、构图、姿态与关系，生成风格转换与主体重演提示词。";
  assert.equal(adaptDefaultInstruction(old, "reenact", 1, 0), text);
  assert.equal(adaptDefaultInstruction(old, "reenact", 1, 1), numberedDefaultInstruction("reenact", 1, 1));
  assert.equal(adaptDefaultInstruction(old, "reenact", 1, 0, "figure"), numberedDefaultInstruction("reenact", 1, 0, "figure"));
  assert.equal(adaptDefaultInstruction("以主体图提供主体身份，以参考图提供风格、构图、姿态与关系，生成风格转换与主体重演提示词。", "reenact", 1, 0), text);
  // Failure branch: an edited old default is the user's own text and stays as written.
  assert.equal(adaptDefaultInstruction(`${old}保留旗袍。`, "reenact", 1, 0), `${old}保留旗袍。`);
});

test("user's saved 身材重建 choice drives the working input and marks an older prompt stale", () => {
  // Given a completed reenact prompt made before the choice existed.
  const job = { id: "j1", mode: "reenact", status: "completed", result: { promptZh: "旧" }, referenceIndex: 1, reenact: { basePrompt: defaultInstructions.reenact } };
  const reference = { image: "data:image/png;base64,cmVm", referenceIndex: 1, reenact: { subjectImage: subject, basePrompt: defaultInstructions.reenact } };
  const legacy = resolve({ instruction: defaultInstructions.reenact, subjectImage: subject, referenceIndex: 1 }, { job, reference });
  // Then old records keep the default method and stay current.
  assert.equal(legacy.variant, "template");
  assert.equal(legacy.variantStale, false);
  assert.equal(action(legacy).needsPrompt, false);
  // When the working input switches to 身材重建.
  const figure = resolve({ instruction: defaultInstructions.reenact, subjectImage: subject, referenceIndex: 1, variant: "figure" }, { job, reference });
  // Then the default instruction follows the method, the old prompt is stale, and the next reverse carries the method.
  assert.equal(figure.variant, "figure");
  assert.equal(figure.variantStale, true);
  assert.equal(figure.instruction, numberedDefaultInstruction("reenact", 1, 1, "figure"));
  assert.equal(action(figure).needsPrompt, true);
  assert.equal(action(figure).instructionStale, true);
  assert.deepEqual(action(figure).reenact, { subjectImage: subject, basePrompt: figure.instruction, variant: "figure" });
  assert.deepEqual(action(legacy).reenact, { subjectImage: subject, basePrompt: legacy.instruction });
});

test("user reviewing a 身材重建 version sees that version's method, not the working input's", () => {
  // Given a historical 身材重建 job and a working input that went back to the default.
  const job = { id: "j2", mode: "reenact", status: "completed", result: { promptZh: "身材" }, referenceIndex: 1,
    reenact: { basePrompt: numberedDefaultInstruction("reenact", 1, 1, "figure"), variant: "figure" } };
  const reference = { image: "data:image/png;base64,cmVm", referenceIndex: 1, reenact: { subjectImage: subject, basePrompt: job.reenact.basePrompt, variant: "figure" } };
  const state = { ...emptyCreationState, versions: { "A:reenact": "j2" } };
  const historical = resolveCreation(state, { projectId: "A", inputs: { reenact: { instruction: defaultInstructions.reenact, subjectImage: subject, referenceIndex: 1 } }, inputVersions: { reenact: "new" } },
    { id: "A", jobs: [job] }, { j2: reference }, "reenact", defaultInstructions.reenact);
  // When the user opens that version, Then it shows 身材重建 and its prompt is current.
  assert.equal(historical.variant, "figure");
  assert.equal(historical.variantStale, false);
  assert.equal(historical.instructionStale, false);
  assert.equal(historical.instruction, job.reenact.basePrompt);
  // When another mode resolves, Then the reenact-only method never leaks into it.
  assert.equal(resolve({ instruction: "x", variant: "figure" }, { mode: "style" }).variant, undefined);
  // When no input or job exists yet, Then the method is the default.
  assert.equal(resolve(undefined).variant, "template");
});

test("user's method change is saved with the reenact input only", async () => {
  // Given the single input writer.
  const sent = [];
  const writer = createInputWriter(async message => { sent.push(message); return { projectId: "A" }; }, () => ({ context: {}, revision: 0 }));
  const selection = { projectId: "A", inputRevision: 3 };
  // When reenact saves 身材重建 and then the default, and style saves with a stray method.
  await writer.save({ selection, mode: "reenact", instruction: "i", subjectImage: subject, variant: "figure" }, () => {});
  await writer.save({ selection, mode: "reenact", instruction: "i", subjectImage: subject, variant: "template" }, () => {});
  await writer.save({ selection, mode: "style", instruction: "i", subjectImage: subject, variant: "figure" }, () => {});
  // Then only the 身材重建 reenact save carries the field; the default is stored as absence, as in old records.
  assert.equal(sent[0].variant, "figure");
  assert.equal(Object.hasOwn(sent[1], "variant"), false);
  assert.equal(Object.hasOwn(sent[2], "variant"), false);
});

test("user's 身材重建 reverse keeps the subject entering the template while style and appearance come from the subject", () => {
  // Given a reenact request with the subject as image 1 and the template as image 2.
  const args = { name: "alchemy", skillPath: "/skill/SKILL.md", imagePath: "/template.png", subjectImagePath: "/subject.png", basePrompt: "身材重建", mode: "reenact" };
  const plain = agentInput(args)[0].text;
  const figure = agentInput({ ...args, variant: "figure" });
  const intent = figure[0].text;
  // Then the images and their order are unchanged.
  assert.deepEqual(figure.filter(x => x.type === "localImage").map(x => x.path), ["/subject.png", "/template.png"]);
  // Then the default method keeps its own division: identity from the subject, style from the template.
  assert.match(plain, /图 1 只提供主体身份特征/);
  assert.match(plain, /图 2 提供其余全部：画风/);
  assert.doesNotMatch(plain, /生成方式为身材重建/);
  // Then 身材重建 still enters the template scene but takes style, form and appearance from the subject.
  assert.match(intent, /生成方式为身材重建：仍让主体进入模板画面/);
  assert.match(intent, /默认以图 1 提供主体身份与辨识特征、外形比例、外观，以及画风/);
  assert.match(intent, /以图 2 提供构图、机位、姿态、表情（含微表情、视线、神态与微动作）、内容关系、场景与光线布局/);
  assert.match(intent, /外观保留图 1 的款式、颜色、材质与标志细节，随模板的姿态或视角重新呈现/);
  assert.match(intent, /以图 1 的画风重新绘制，不沿用图 2 的画风/);
  assert.doesNotMatch(intent, /以图 2 提供风格/);
  // Then the shared mood and body rules name the method's sources instead of contradicting them.
  const texts = figure.filter(x => x.type === "text").map(x => x.text).join("\n");
  assert.match(texts, /身材重建方式下色光与画法氛围取主体图/);
  assert.match(texts, /身材重建方式的体型与比例风格都取主体图/);
  // Failure branch: the method is refused outside reenact and for unknown values.
  assert.throws(() => agentInput({ ...args, mode: "style", variant: "figure" }), /生成方式/);
  assert.throws(() => agentInput({ ...args, variant: "body" }), /生成方式/);
});

test("user's default reenact takes only identity from the subject, and art style plus what the subject wears and holds from the template", () => {
  // Given a default reenact reverse with the subject as image 1 and the template as image 2, and the same request under 身材重建.
  const args = { name: "alchemy", skillPath: "/skill/SKILL.md", imagePath: "/template.png", subjectImagePath: "/subject.png", basePrompt: "重演", mode: "reenact" };
  const plain = agentInput(args)[0].text, figure = agentInput({ ...args, variant: "figure" })[0].text;
  // Then the default states its split item by item: image 1 gives identity only, image 2 gives everything else.
  assert.match(plain, /图 1 只提供主体身份特征：人物与拟人角色为脸型五官、发型发色、肤色与体型/);
  assert.match(plain, /图 2 提供其余全部：画风（[^）]+）、穿戴与手持物（人物与拟人角色的服饰、配件、发饰与手持物，动物的佩戴物）、构图/);
  // Then the subject's own clothing never enters, however recognisable, and the template's is written onto the subject's body.
  assert.match(plain, /图 1 的服饰、配件、手持物与背景不进入画面，即使它们很有辨识度/);
  assert.match(plain, /写出图 2 穿戴的款式、颜色、材质与标志细节，按图 1 主体的体型重新穿着/);
  // Then each method says how it differs from the other, so the two cannot be mistaken for each other.
  assert.match(plain, /与「身材重建」的区别：身材重建才把外观与画风改取主体图/);
  assert.match(figure, /与默认方式「主体进入模板画面」的区别：默认方式只取主体图的身份特征/);
  // Then the Agent commits to the split in its first observation, before writing the prompt.
  for (const intent of [plain, figure]) assert.match(intent, /observations 第一条写出本次分工/);
  // Then the shared appearance rule gives the same sources instead of binding all appearance to the identity source.
  const texts = agentInput(args).filter(x => x.type === "text").map(x => x.text).join("\n");
  assert.match(texts, /主体重演默认方式的身份特征取主体图、穿戴与手持物取模板，身材重建方式的穿戴与手持物也取主体图/);
  assert.doesNotMatch(texts, /按身份来源逐个绑定/);
  // Failure branch: a user who locks the subject's clothing still keeps it.
  assert.match(plain, /若用户要求保留图 1 的姿势、表情、服饰、背景或构图，就保留对应字段/);
});

test("user's paired style and multi-image reverses also state their split in the first observation", () => {
  // Given a paired style reverse and a multi-image reenact reverse.
  const base = { name: "alchemy", skillPath: "/skill/SKILL.md", imagePath: "/template.png", basePrompt: "按默认分工" };
  const paired = agentInput({ ...base, mode: "style", subjectImagePath: "/subject.png" })[0].text;
  const multi = agentInput({ ...base, mode: "multi-reenact", subjectImagePaths: ["/a.png", "/b.png"], subjects: [{ id: "a", role: "人物" }, { id: "b", role: "宠物" }] })[0].text;
  // Then each asks the Agent to write which image gives what, and what stays out, before writing the prompt.
  for (const intent of [paired, multi]) assert.match(intent, /observations 第一条写出本次分工/);
});

test("user's subject reenact with a non-human subject lets the agent identify what the subject is under either method", () => {
  // Given a reenact reverse whose subject may be a person, an animal or an object, under the default method and under 身材重建.
  const args = { name: "alchemy", skillPath: "/skill/SKILL.md", imagePath: "/template.png", subjectImagePath: "/subject.png", basePrompt: "重演", mode: "reenact" };
  for (const variant of [undefined, "figure"]) {
    const intent = agentInput({ ...args, variant })[0].text;
    // Then the agent first identifies the subject's actual category from the image, without a closed list, and picks identity cues for it.
    assert.match(intent, /先识别图 1 主体的实际类别（人物、拟人角色、动物、物品、载具、建筑、食物等，不限于此）/, String(variant));
    assert.match(intent, /人物看五官、发型与体型，动物看物种、体态、毛色与花纹，物品等其他主体看轮廓、关键部件、材质与标识/, String(variant));
    // Then the template's pose and expression transfer only when the subject can carry them; otherwise placement and camera still apply.
    assert.match(intent, /模板的姿态与表情在主体能兼容时转译为相应的动作、朝向、摆放或状态/, String(variant));
    assert.match(intent, /不能兼容时只取模板的构图、机位、位置与大小关系/, String(variant));
    // Failure branch: a non-human subject keeps its own structure instead of borrowing the template's anatomy.
    assert.match(intent, /非人主体保持其自身结构，不因模板姿态添加五官、肢体或人格/, String(variant));
  }
});

test("user's 身材重建 with a non-human subject maps form and appearance to the subject's category", () => {
  // Given 身材重建, whose subject supplies form and appearance.
  const args = { name: "alchemy", skillPath: "/skill/SKILL.md", imagePath: "/template.png", subjectImagePath: "/subject.png", basePrompt: "身材重建", mode: "reenact" };
  const intent = agentInput({ ...args, variant: "figure" })[0].text;
  // Then form and appearance are read per category.
  assert.match(intent, /人物与拟人角色的外形比例是体型与比例风格，外观是服饰与配件/);
  assert.match(intent, /动物的外形比例是体态与比例，外观是毛色、花纹与佩戴物/);
  assert.match(intent, /物品等其他主体的外形比例是几何形状与部件比例，外观是外壳、包装、表面材质、颜色、图案与标识/);
  // Then the default method keeps the template as the source of style and does not take form and appearance from the subject.
  assert.doesNotMatch(agentInput(args)[0].text, /外形比例|外观是/);
});
