import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { agentInput, runAgent, spriteBackOutputSchema, spriteOutputSchema } from "../bridge/agent.ts";
import { taskResources } from "../bridge/skill-resources.ts";
import { SPRITE_ACTION_PRESETS, SPRITE_PLAYBACKS } from "../lib/sprite.ts";
import { STANCE } from "../lib/sprite-rig.ts";
import { SPRITE_PLAYBACK_EVAL } from "./support/sprite-playback-eval.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillPath = join(root, ".agents/skills/sprite/SKILL.md");
const settings = { view: "platformer", action: "收伞甩水", frameCount: 4, style: "厚涂 Q 版" };
// 每帧带骨架姿态：着地帧用中立站姿，腾空帧双脚离地（docs/plans/sprite-pose-sheet.md §5）。
const LIFTED = { leftFoot: { out: 8, forward: 6, up: 14, turn: 0, pitch: -20 }, rightFoot: { out: 8, forward: -10, up: 20, turn: 0, pitch: -50 } };
const frame = (name, contact = "ground") =>
  ({ name, poseZh: `${name} 姿态`, poseEn: `${name} pose`, pose: { ...structuredClone(STANCE), ...(contact === "air" ? LIFTED : {}) }, durationMs: 100, contact });
const plan = (overrides = {}) => ({
  title: "撑伞的邮差",
  observations: ["红色雨伞，伞骨八根", "邮差帽压低到眉上"],
  character: { anchorsZh: ["红色雨伞", "邮差帽"], anchorsEn: ["red umbrella", "mail cap"], palette: ["#1f3a5f", "#c0392b"], proportion: "约 3 头身", heads: 3, foot: 0.55, hand: 0.4, leg: 0.94, trunk: 0.95, arm: 0.81, stance: structuredClone(STANCE) },
  style: { zh: "厚涂 Q 版", en: "chunky painted chibi" },
  anchorPrompt: { zh: "邮差中立站姿全身，正侧面朝右", en: "the mail carrier in a neutral full-body stance, facing right in profile" },
  playback: "once",
  frames: [frame("ready"), frame("shake"), frame("spin", "air"), frame("settle")],
  negativePrompt: "地面, 投影",
  uncertainties: [],
  ...overrides,
});
const texts = input => input.filter(item => item.type === "text").map(item => item.text).join("\n");
const actionsPath = join(dirname(skillPath), "references", "actions.md");
/** actions.md 的「播放方式」一节（到下一个二级标题为止）。 */
const playbackSection = text => {
  const start = text.indexOf("\n## 播放方式\n");
  assert.ok(start >= 0, "actions.md has a 播放方式 section");
  const rest = text.slice(start + 1), end = rest.indexOf("\n## ", 1);
  return end < 0 ? rest : rest.slice(0, end);
};
/** 该节例子表的每一行：| 动作 | `playback` | … → [动作, playback]。 */
const playbackRows = section => [...section.matchAll(/^\|\s*([^|`\n]+?)\s*\|\s*`(once|move|loop)`\s*\|/gm)].map(match => [match[1], match[2]]);

test("user's sprite skill ships with its five references and names itself sprite", async () => {
  // Given the release copy of the sprite skill, When an Agent loads it, Then it declares its name and links every reference it relies on.
  const skill = await readFile(skillPath, "utf8");
  assert.match(skill, /^---\nname: sprite\ndescription: \S.+\n---\n/);
  for (const name of ["views", "actions", "consistency", "transparency", "pose"]) {
    assert.ok(skill.includes(`](references/${name}.md)`), `SKILL.md links references/${name}.md`);
    await access(join(dirname(skillPath), "references", `${name}.md`));
  }
});

test("user: Given a photo and sprite settings, When the planning input is built, Then the Agent sees the photo once, the settings as data and the sprite skill", () => {
  const input = agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png", sprite: settings });
  // The photo is the only image, and the skill is the sprite skill.
  assert.deepEqual(input.filter(item => item.type === "localImage"), [{ type: "localImage", path: "/photos/postman.png" }]);
  assert.deepEqual(input.filter(item => item.type === "skill"), [{ type: "skill", name: "sprite", path: skillPath }]);
  const text = texts(input);
  // The view is named in the user's words; the free-text action and style reach the Agent quoted as data, not spliced into the rules.
  assert.match(text, /横版/);
  assert.ok(text.includes(JSON.stringify(settings.action)) && text.includes(JSON.stringify(settings.style)), "action and style are quoted");
  assert.match(text, /4 帧/);
  // The Agent must look closely at the photo, and is asked for the sprite plan, not alchemy's prompt fields.
  assert.match(text, /alchemy_inspect_image/);
  assert.doesNotMatch(text, /promptZh|promptEn|editProfile|\[SUBJECT\]/);
  // Without a style preference, nothing stands in for it.
  const plain = texts(agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png", sprite: { view: "top-down", action: "打喷嚏", frameCount: 6 } }));
  assert.match(plain, /俯视/);
  assert.match(plain, /6 帧/);
  assert.doesNotMatch(plain, /undefined|null/);
});

test("user's sprite planning refuses inputs that break the sprite path", () => {
  // Given a sprite task without its frozen settings, or with a subject image, When its input is built, Then it fails instead of planning from a guess.
  assert.throws(() => agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png" }), /互动精灵任务缺少精灵设置/);
  assert.throws(() => agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png", subjectImagePath: "/photos/other.png", sprite: settings }), /互动精灵不接受主体图/);
  // Given another path's task carrying sprite settings, Then it is refused too.
  assert.throws(() => agentInput({ name: "alchemy", skillPath, mode: "recreate", imagePath: "/photos/postman.png", sprite: settings }), /完整复刻不接受精灵设置/);
});

test("user: Given a sprite task for a CLI Agent, When its resources are snapshotted, Then the Agent can read the sprite references and none of alchemy's", async t => {
  const dir = await mkdtemp(join(tmpdir(), "reframe-sprite-resources-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: join(root, "public/icon/128.png"), sprite: settings });
  const { references, skillText } = await taskResources(input, dir, { label: "Pi" });
  assert.deepEqual(Object.keys(references).sort(), ["references/actions.md", "references/consistency.md", "references/pose.md", "references/transparency.md", "references/views.md"]);
  assert.match(skillText.join("\n"), /^name: sprite$/m);
});

test("user: Given the Agent returns a sprite plan, When the reverse finishes, Then the result carries the parsed plan and the anchor prompt", async () => {
  // Given a runner that answers with a padded plan.
  const calls = [];
  const run = async args => { calls.push(args); return { text: JSON.stringify(plan({ title: "  撑伞的邮差 ", unknown: true })) }; };
  // When the sprite task runs through the Agent.
  const result = await runAgent({ run, mode: "sprite", sprite: settings, imagePath: "/photos/postman.png", skillPath, modelSettings: { model: "synthetic" } });
  // Then the runner was held to the sprite schema, with the sprite skill in its input.
  assert.equal(calls[0].schema, spriteOutputSchema);
  assert.deepEqual(calls[0].input.at(-1), { type: "skill", name: "sprite", path: skillPath });
  // And the result reads like any reverse (its prompt is the anchor prompt) while the plan travels whole and trimmed.
  assert.equal(result.title, "撑伞的邮差");
  assert.equal(result.promptZh, plan().anchorPrompt.zh);
  assert.equal(result.promptEn, plan().anchorPrompt.en);
  assert.equal(result.negativePrompt, "地面, 投影");
  assert.deepEqual(result.observations, plan().observations);
  assert.deepEqual(result.uncertainties, []);
  assert.deepEqual(result.sprite.frames.map(item => [item.name, item.contact]), [["ready", "ground"], ["shake", "ground"], ["spin", "air"], ["settle", "ground"]]);
  assert.deepEqual(result.sprite.character.palette, ["#1f3a5f", "#c0392b"]);
  assert.equal(result.sprite.playback, "once");
  assert.equal(result.sprite.unknown, undefined);
});

test("user: Given the sprite skill, When an Agent plans a run, a breathing loop or a one-off action, Then the skill tells it to choose once, move or loop", async () => {
  const skill = await readFile(skillPath, "utf8");
  const actions = await readFile(join(dirname(skillPath), "references", "actions.md"), "utf8");
  for (const value of ["once", "move", "loop"]) {
    assert.ok(skill.includes(`\`${value}\``), `SKILL.md lists playback ${value}`);
    assert.ok(actions.includes(`\`${value}\``), `actions.md explains when to use ${value}`);
  }
  assert.match(skill, /`playback`/);
  // Failure path: a run is a moving loop, not a one-off; the skill must say so rather than leave it to the contact rule.
  assert.match(actions, /跑[^\n]*`move`|`move`[^\n]*跑/);
  assert.match(actions, /待机呼吸[^\n]*`loop`|`loop`[^\n]*待机呼吸/);
});

test("user: Given a 互动精灵 seen from the side whose two forelegs both bear weight, When the Agent writes each frame's text pose, Then the skill tells it to name which leg is in front and which is the near one, never just 一前一后", async () => {
  const actions = await readFile(join(dirname(skillPath), "references", "actions.md"), "utf8");
  const rule = actions.split("\n").find(line => line.startsWith("- `poseZh` / `poseEn`"));
  assert.ok(rule, "actions.md has the poseZh rule");
  // Two limbs of one shape cannot be told apart by the template alone: the text must say which is in front and which is near.
  assert.match(rule, /哪一条在前/);
  assert.match(rule, /近侧[^。]*远侧/);
  // Failure path: the vague wording a real plan used (and the model then drew the near foreleg in front) is named as the thing not to write.
  assert.match(rule, /不写“一前一后”/);
});

test("user gets an explicit failure when the Agent's sprite plan does not fit the settings", async () => {
  // Given plans that break a rule, When the reverse finishes, Then it fails with the broken rule named, never a partial plan.
  const runWith = value => runAgent({ run: async () => ({ text: typeof value === "string" ? value : JSON.stringify(value) }), mode: "sprite", sprite: settings,
    imagePath: "/photos/postman.png", skillPath, modelSettings: { model: "synthetic" } });
  await assert.rejects(runWith(plan({ frames: plan().frames.slice(0, 3) })), /精灵计划帧数与设置不符（应为 4 帧）/);
  await assert.rejects(runWith(plan({ frames: [frame("a"), { ...frame("b"), poseZh: "" }, frame("c"), frame("d")] })), /第 2 帧缺少姿态/);
  await assert.rejects(runWith(plan({ anchorPrompt: { zh: "[SUBJECT] 站立", en: "[SUBJECT] standing" } })), /精灵计划含未替换的 \[SUBJECT\]/);
  await assert.rejects(runWith(plan({ observations: "看过了" })), /结果格式错误：observations/);
  await assert.rejects(runWith("not json"), /精灵计划无效/);
  // A plan without its skeleton, or one whose contact contradicts it, is refused whole: there is no template to draw the sheet from.
  const { heads, ...character } = plan().character;
  assert.equal(heads, 3);
  await assert.rejects(runWith(plan({ character })), /精灵计划头身比无效/);
  await assert.rejects(runWith(plan({ frames: plan().frames.map((item, index) => index === 1 ? { ...item, pose: undefined } : item) })), /第 2 帧骨架姿态无效/);
  await assert.rejects(runWith(plan({ frames: plan().frames.map((item, index) => index === 2 ? { ...item, contact: "ground" } : item) })), /第 3 帧接地状态与骨架不符/);
});

test("sprite output schema is strict enough for every Agent adapter", () => {
  // Codex requires strict structured output: every object closed and every property required; Claude Code and Pi read the same schema.
  const allowed = new Set(["type", "properties", "required", "additionalProperties", "items", "enum"]);
  const visit = (node, path) => {
    for (const key of Object.keys(node)) assert.ok(allowed.has(key), `${path} uses unsupported keyword ${key}`);
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false, `${path} is closed`);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), `${path} requires every property`);
      for (const [key, child] of Object.entries(node.properties)) visit(child, `${path}.${key}`);
    }
    if (node.type === "array") visit(node.items, `${path}[]`);
  };
  visit(spriteOutputSchema, "plan");
  assert.deepEqual(Object.keys(spriteOutputSchema.properties).sort(), ["anchorPrompt", "character", "frames", "negativePrompt", "observations", "playback", "style", "title", "uncertainties"]);
  assert.deepEqual(spriteOutputSchema.properties.playback, { type: "string", enum: ["once", "move", "loop"] });
  const frameSchema = spriteOutputSchema.properties.frames.items;
  assert.deepEqual(Object.keys(frameSchema.properties).sort(), ["contact", "durationMs", "name", "pose", "poseEn", "poseZh"]);
  assert.deepEqual(frameSchema.properties.contact.enum, ["ground", "air"]);
  assert.equal(frameSchema.properties.durationMs.type, "integer");
});

test("user: Given the planner's output schema, When an Agent is held to it, Then it must write the head count, the character's own leg, trunk and arm lengths and, for every frame, the whole skeleton the rig reads", () => {
  assert.deepEqual(Object.keys(spriteOutputSchema.properties.character.properties).sort(), ["anchorsEn", "anchorsZh", "arm", "foot", "hand", "heads", "leg", "palette", "proportion", "stance", "trunk"]);
  assert.deepEqual([...spriteOutputSchema.properties.character.required].sort(), Object.keys(spriteOutputSchema.properties.character.properties).sort(), "every character field is written");
  for (const key of ["heads", "foot", "hand", "leg", "trunk", "arm"]) assert.deepEqual(spriteOutputSchema.properties.character.properties[key], { type: "number" }, key);
  // The pose names exactly the parts of a SpritePose, each a closed object of numbers, so a plan the schema lets through has nothing parseSpritePose misses:
  // every hand and foot is written with where it is and which way it points.
  const pose = spriteOutputSchema.properties.frames.items.properties.pose;
  assert.deepEqual(Object.keys(pose.properties), Object.keys(STANCE));
  for (const [part, value] of Object.entries(STANCE)) {
    assert.deepEqual(Object.keys(pose.properties[part].properties), Object.keys(value), part);
    assert.ok(Object.values(pose.properties[part].properties).every(item => item.type === "number"), `${part} is numbers`);
  }
  // The pose is written before the contact it must agree with.
  const order = Object.keys(spriteOutputSchema.properties.frames.items.properties);
  assert.ok(order.indexOf("pose") < order.indexOf("contact"));
  // The character's own stance is written as a whole skeleton too: the 定稿帧 stands in it.
  assert.deepEqual(spriteOutputSchema.properties.character.properties.stance, pose);
  // The back schema keeps the same skeleton: both facings share one pose per frame.
  assert.deepEqual(spriteBackOutputSchema.properties.frames.items.properties.pose, pose);
  assert.deepEqual(spriteBackOutputSchema.properties.character, spriteOutputSchema.properties.character);
});

test("user: Given the preset actions 待机呼吸、跑步、跳跃、挥手, When an Agent reads the skill's 播放方式, Then each preset has exactly one answer; an example that contradicts the question set is refused", async () => {
  const rows = playbackRows(playbackSection(await readFile(actionsPath, "utf8")));
  // The presets the user can pick with one click are the ones the skill must never get wrong.
  assert.deepEqual([...SPRITE_ACTION_PRESETS], ["待机呼吸", "跑步", "跳跃", "挥手"]);
  const expected = { 待机呼吸: "loop", 跑步: "move", 跳跃: "once", 挥手: "once" };
  for (const preset of SPRITE_ACTION_PRESETS) assert.deepEqual(rows.filter(([action]) => action === preset), [[preset, expected[preset]]], `${preset} has one answer in the example table`);
  // Failure path: no action is listed twice, and no example disagrees with the question set.
  assert.equal(new Set(rows.map(([action]) => action)).size, rows.length, "an action is listed once");
  const answers = new Map(Object.entries(SPRITE_PLAYBACK_EVAL).flatMap(([playback, actions]) => actions.map(action => [action, playback])));
  for (const [action, playback] of rows) assert.equal(answers.get(action), playback, `${action} → ${playback} agrees with the question set`);
  // Representative, not the whole set: every playback shows boundary cases beyond the presets, and the table stays short.
  for (const value of SPRITE_PLAYBACKS) assert.ok(rows.filter(([action, playback]) => playback === value && !SPRITE_ACTION_PRESETS.includes(action)).length >= 2, `${value} has boundary examples`);
  assert.ok(rows.length <= 16, "the skill keeps a few representative examples, not the question set");
});

test("user: Given any action, When the Agent follows the skill, Then it decides the playback before splitting frames, by two ordered questions that never ask whether the frames are drawn in place", async () => {
  const skill = await readFile(skillPath, "utf8");
  const actions = await readFile(actionsPath, "utf8");
  // SKILL.md: 定播放方式 is a step before 拆动作, and the steps stay numbered in order.
  const steps = [...skill.matchAll(/^(\d+)\. \*\*(.+?)。\*\*/gm)].map(match => [Number(match[1]), match[2]]);
  const names = steps.map(([, name]) => name);
  assert.deepEqual(steps.map(([number]) => number), steps.map((_, index) => index + 1));
  assert.ok(names.includes("定播放方式") && names.includes("拆动作"), "both steps exist");
  assert.ok(names.indexOf("定播放方式") < names.indexOf("拆动作"), "the playback is decided before the frames are split");
  // actions.md: the playback section comes first too, because how the frames join depends on it.
  assert.ok(actions.indexOf("\n## 播放方式\n") < actions.indexOf("\n## 拆法\n"), "播放方式 precedes 拆法");
  const section = playbackSection(actions);
  // Two questions, in order: does the action end by itself → once; otherwise, is it how the character travels → move, else loop.
  const questions = [...section.matchAll(/^\d\. (.+)$/gm)].map(match => match[1]);
  assert.equal(questions.length, 2, "two ordered questions");
  assert.ok(/结束/.test(questions[0]) && /`once`/.test(questions[0]) && !/`move`|`loop`/.test(questions[0]), "question 1 settles once");
  assert.match(questions[0], /后/, "an action written as stages (…后…) has an end");
  assert.ok(/位移/.test(questions[1]) && /`move`/.test(questions[1]) && /`loop`/.test(questions[1]) && !/`once`/.test(questions[1]), "question 2 settles move or loop");
  // Failure path: 「原地」 is how every frame is drawn, so it must not decide the playback anywhere.
  assert.match(section, /画在原地[^。\n]*画法[^。\n]*与播放方式无关/);
  assert.doesNotMatch(questions[1], /原地/);
  const step = skill.split("\n").find(line => /^\d+\. \*\*定播放方式。\*\*/.test(line));
  assert.doesNotMatch(step, /原地/);
});

test("user: Given sprite settings, When the planning input is built, Then the Agent is asked for every field of the plan, playback included, and told to decide the playback before splitting frames", () => {
  const text = texts(agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png", sprite: { view: "isometric", action: "跑步", frameCount: 6 } }));
  // The return-field list and the output schema name the same fields: one left out is one the Agent may forget.
  for (const key of Object.keys(spriteOutputSchema.properties)) assert.ok(text.includes(key), `the input asks for ${key}`);
  assert.match(text, /先定 playback[^。]*再拆 frames/);
  // The skeleton is asked for by name: the head count, each frame's pose, and that contact must agree with the feet.
  assert.match(text, /character[^。]*heads/);
  assert.match(text, /character[^。]*foot[^。]*hand/);
  // The character's own stance and how it moves: a person stands and moves like a person, a monster like its own body.
  assert.match(text, /character[^。]*stance[^。]*站姿/);
  assert.match(text, /anchorPrompt（[^）]*stance/);
  assert.match(text, /人像人[^。]*怪物像怪物/);
  assert.match(text, /pose[^。]*turn[^。]*pitch/);
  assert.match(text, /frames[^。]*pose/);
  assert.match(text, /contact[^。]*pose[^。]*一致/);
  // A planted hand holds a frame on the ground as a foot does (a dog's forelegs, a cartwheel), so the rule names hands and feet.
  assert.match(text, /air 帧[^。]*手[^。]*脚[^。]*up 都大于 0/);
  assert.match(text, /ground 帧[^。]*撑地的手/);
  assert.doesNotMatch(text, /pose 的双脚一致/);
});

// A sprite with a back facing (docs/plans/sprite-facing.md §3.3): the same plan also writes the back anchor and each frame's back pose.
const backSettings = { view: "isometric", action: "跑步", frameCount: 4, back: true };
const backFrame = (name, contact = "ground") => ({ ...frame(name, contact), backPoseZh: `${name} 背面姿态`, backPoseEn: `${name} pose from behind` });
const backPlan = (overrides = {}) => plan({
  anchorPrompt: { zh: "邮差中立站姿全身，身体朝向画面右下", en: "the mail carrier in a neutral full-body stance, body facing screen bottom-right" },
  backAnchorPrompt: { zh: " 同一邮差转身，身体朝向画面右上，看得到后脑与背包 ", en: " the same mail carrier turned away, body facing screen top-right, back of the head and satchel visible " },
  playback: "move",
  frames: [backFrame("contact-1"), backFrame("pass-1", "air"), backFrame("contact-2"), backFrame("pass-2", "air")],
  ...overrides,
});
const section = (text, heading) => text.match(new RegExp(`^## ${heading}[^\\n]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m"))?.[1] ?? assert.fail(`no section ${heading}`);

test("sprite output schema with a back facing adds exactly the back anchor prompt and each frame's back pose, as strict as the front one", () => {
  const allowed = new Set(["type", "properties", "required", "additionalProperties", "items", "enum"]);
  const visit = (node, path) => {
    for (const key of Object.keys(node)) assert.ok(allowed.has(key), `${path} uses unsupported keyword ${key}`);
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false, `${path} is closed`);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), `${path} requires every property`);
      for (const [key, child] of Object.entries(node.properties)) visit(child, `${path}.${key}`);
    }
    if (node.type === "array") visit(node.items, `${path}[]`);
  };
  visit(spriteBackOutputSchema, "plan");
  assert.notEqual(spriteBackOutputSchema, spriteOutputSchema);
  const without = (object, keys) => Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
  const sorted = list => [...list].sort();
  // The back anchor prompt is a bilingual pair like the front one.
  assert.deepEqual(spriteBackOutputSchema.properties.backAnchorPrompt, spriteOutputSchema.properties.anchorPrompt);
  const backFrames = spriteBackOutputSchema.properties.frames.items, frontFrames = spriteOutputSchema.properties.frames.items;
  assert.deepEqual([backFrames.properties.backPoseZh, backFrames.properties.backPoseEn], [{ type: "string" }, { type: "string" }]);
  // Nothing else differs from the front-only schema.
  assert.deepEqual(without(backFrames.properties, ["backPoseZh", "backPoseEn"]), frontFrames.properties);
  assert.deepEqual(sorted(backFrames.required), sorted([...frontFrames.required, "backPoseZh", "backPoseEn"]));
  assert.deepEqual(without(spriteBackOutputSchema.properties, ["backAnchorPrompt", "frames"]), without(spriteOutputSchema.properties, ["frames"]));
  assert.deepEqual(sorted(spriteBackOutputSchema.required), sorted([...spriteOutputSchema.required, "backAnchorPrompt"]));
  // The front-only schema has none of it: its fields are all required, so an optional back could not live there.
  assert.equal(spriteOutputSchema.properties.backAnchorPrompt, undefined);
  assert.deepEqual(Object.keys(frontFrames.properties).filter(key => /back/i.test(key)), []);
});

test("user: Given settings with a back facing, When the planning input is built, Then the Agent is asked for the back anchor and each frame's back pose; without it the input does not mention a back", () => {
  const withBack = texts(agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png", sprite: backSettings }));
  // Every field of the schema it is held to is named, the three back fields included.
  for (const key of Object.keys(spriteBackOutputSchema.properties)) assert.ok(withBack.includes(key), `the input names ${key}`);
  for (const key of ["backPoseZh", "backPoseEn"]) assert.ok(withBack.includes(key), `the input names ${key}`);
  // It says which way each facing looks, and that the two cycles share their frames.
  assert.match(withBack, /背面[^。]*画面右上/);
  assert.match(withBack, /正面[^。]*画面右下/);
  assert.match(withBack, /帧名、时长与接地[^。]*共用|共用[^。]*帧名、时长与接地/);
  // What the photo does not show of the back is continued from what it shows and reported, not invented silently.
  assert.match(withBack, /背面[^。]*uncertainties/);
  assert.doesNotMatch(withBack, /undefined|null/);
  // Top-down takes the same two facings.
  assert.match(texts(agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png", sprite: { ...backSettings, view: "top-down" } })), /背面[^。]*画面右上/);
  // Without a back facing the input is the one it always was: no back field, no word about a back.
  for (const sprite of [settings, { ...backSettings, back: undefined }, { view: "top-down", action: "打喷嚏", frameCount: 6 }])
    assert.doesNotMatch(texts(agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png", sprite })), /背面|backAnchorPrompt|backPose/);
  // Failure path: 横版 has no back facing, so the input is refused instead of planned.
  assert.throws(() => agentInput({ name: "sprite", skillPath, mode: "sprite", imagePath: "/photos/postman.png", sprite: { ...settings, back: true } }), /横版不提供背面朝向/);
});

test("user: Given settings with a back facing, When the reverse finishes, Then the Agent was held to the back schema and the plan carries both facings; a plan without its back fails", async () => {
  const calls = [];
  const runWith = (value, sprite = backSettings) => runAgent({ run: async args => { calls.push(args); return { text: JSON.stringify(value) }; }, mode: "sprite", sprite,
    imagePath: "/photos/postman.png", skillPath, modelSettings: { model: "synthetic" } });
  const result = await runWith(backPlan());
  assert.equal(calls[0].schema, spriteBackOutputSchema);
  // The result still reads like any reverse: its prompt is the front anchor prompt.
  assert.equal(result.promptZh, backPlan().anchorPrompt.zh);
  assert.deepEqual(result.sprite.backAnchorPrompt, { zh: "同一邮差转身，身体朝向画面右上，看得到后脑与背包", en: "the same mail carrier turned away, body facing screen top-right, back of the head and satchel visible" });
  assert.deepEqual(result.sprite.frames.map(item => [item.name, item.back.poseZh, item.back.poseEn]),
    ["contact-1", "pass-1", "contact-2", "pass-2"].map(name => [name, `${name} 背面姿态`, `${name} pose from behind`]));
  // Failure paths: the back was asked for and the plan lacks part of it.
  const { backAnchorPrompt, ...noAnchor } = backPlan();
  assert.ok(backAnchorPrompt);
  await assert.rejects(runWith(noAnchor), /精灵计划缺少背面/);
  await assert.rejects(runWith(backPlan({ frames: [backFrame("a"), { ...backFrame("b"), backPoseEn: " " }, backFrame("c"), backFrame("d")] })), /精灵计划缺少背面/);
  await assert.rejects(runWith(backPlan({ backAnchorPrompt: { zh: "[SUBJECT] 转身", en: "[SUBJECT] turned away" } })), /精灵计划含未替换的 \[SUBJECT\]/);
  // A task without a back facing is held to the front schema, and a back the Agent wrote anyway is not kept.
  const frontOnly = await runWith(backPlan(), { ...backSettings, back: undefined });
  assert.equal(calls.at(-1).schema, spriteOutputSchema);
  assert.equal(frontOnly.sprite.backAnchorPrompt, undefined);
  assert.deepEqual(Object.keys(frontOnly.sprite.frames[0]).sort(), ["contact", "durationMs", "name", "pose", "poseEn", "poseZh"]);
});

test("user: Given the sprite skill, When an Agent plans a sprite with a back facing, Then the skill says where each facing looks, how the back is written and when to write it", async () => {
  const skill = await readFile(skillPath, "utf8");
  const views = await readFile(join(dirname(skillPath), "references", "views.md"), "utf8");
  const consistency = await readFile(join(dirname(skillPath), "references", "consistency.md"), "utf8");
  // 等距 and 俯视 each give both facings their camera sentence, in both languages: the front looks screen bottom-right, the back top-right.
  for (const heading of ["等距", "俯视"]) {
    const text = section(views, heading);
    assert.match(text, /正面[^\n]*画面右下/, `${heading} front`);
    assert.match(text, /背面[^\n]*画面右上/, `${heading} back`);
    assert.match(text, /screen bottom-right/, `${heading} front in English`);
    assert.match(text, /screen top-right/, `${heading} back in English`);
  }
  // 俯视 no longer faces straight down the screen: mirroring a figure that faces the camera gives nothing new.
  assert.doesNotMatch(section(views, "俯视"), /面朝画面下方|facing screen bottom(?!-right)/);
  // 横版 keeps its one facing and says it has no back.
  const platformer = section(views, "横版");
  assert.match(platformer, /面朝画面右侧/);
  assert.match(platformer, /不提供背面|没有背面/);
  // The camera stays where it is for the back, and the other two directions come from mirroring.
  assert.match(views, /背面[^\n]*(镜头|机位)不变|(镜头|机位)不变[^\n]*背面/);
  assert.match(views, /镜像/);

  // SKILL.md has a numbered step for the back, after the frames are split, that applies only when the settings ask for it.
  const steps = [...skill.matchAll(/^(\d+)\. \*\*([^*]+)\*\*(.*)$/gm)].map(([, number, name, rest]) => ({ number: Number(number), name, rest }));
  assert.deepEqual(steps.map(step => step.number), steps.map((_, index) => index + 1), "steps are numbered consecutively");
  const backStep = steps.find(step => /背面/.test(step.name)) ?? assert.fail("no step for the back facing");
  const split = steps.find(step => /拆动作/.test(step.name));
  assert.ok(backStep.number > split.number, "the back is written after the frames are split");
  assert.match(backStep.rest, /设置[^。]*含背面|含背面时/);
  for (const field of ["backAnchorPrompt", "backPoseZh", "backPoseEn"]) assert.ok(backStep.rest.includes(`\`${field}\``), `the back step names ${field}`);
  // The two cycles share names, durations and contact, so they stay in step.
  assert.match(backStep.rest, /帧名、时长与接地[^。]*共用|共用[^。]*帧名、时长与接地/);
  // The output section lists the three fields, and tells the Agent to leave them out when no back was asked for.
  const output = section(skill, "输出");
  for (const field of ["backAnchorPrompt", "backPoseZh", "backPoseEn"]) assert.ok(output.includes(`\`${field}\``), `the output section lists ${field}`);
  assert.match(output, /(没有|不含|未选)背面[^。\n]*不(写|输出|返回)/);
  // What the photo does not show of the back goes to uncertainties.
  assert.match(skill + views, /背面[^\n]*`?uncertainties`?/);
  // The identity anchors say how they read from behind.
  assert.match(consistency, /背面/);
});

test("user: Given the sprite skill, When an Agent plans the frames, Then the skill has it write the head count and every frame's skeleton, and says the frames are drawn as one sheet from it", async () => {
  const skill = await readFile(skillPath, "utf8");
  const read = name => readFile(join(dirname(skillPath), "references", `${name}.md`), "utf8");
  // A numbered step of its own, after the frames are split (the poses are of those frames), pointing at the pose reference.
  const steps = [...skill.matchAll(/^(\d+)\. \*\*([^*]+)\*\*(.*)$/gm)].map(([, number, name, rest]) => ({ number: Number(number), name, rest }));
  assert.deepEqual(steps.map(step => step.number), steps.map((_, index) => index + 1), "steps are numbered consecutively");
  const poseStep = steps.find(step => /骨架/.test(step.name)) ?? assert.fail("no step for the skeleton");
  assert.ok(poseStep.number > steps.find(step => /拆动作/.test(step.name)).number, "the skeleton is written after the frames are split");
  assert.ok(poseStep.rest.includes("](references/pose.md)"), "the step links the pose reference");
  for (const field of ["heads", "foot", "hand", "pose", "turn", "pitch"]) assert.ok(poseStep.rest.includes(`\`${field}\``), `the skeleton step names ${field}`);
  assert.match(poseStep.rest, /`contact`[^。]*一致/);
  // The hand and foot sizes come from the character as a whole; an action done in place keeps its facing.
  assert.match(poseStep.rest, /`foot`[^。]*整体|整体[^。]*`foot`/);
  assert.match(poseStep.rest, /原地[^。]*`torso\.turn`[^。]*`head\.turn`[^。]*不变/);
  // The head count is the character's and the style's, never the camera's: one photo, one style, one number in every view.
  assert.match(poseStep.rest, /`heads`[^。]*视角无关/);
  assert.match(await read("pose"), /同一张照片、同一画风[^。\n]*同一个 `heads`[^。\n]*不为[^。\n]*辨识度/);
  // The output section lists every field.
  const output = section(skill, "输出");
  assert.match(output, /`character`[^\n]*`heads`[^\n]*`foot`[^\n]*`hand`/);
  assert.match(output, /`frames`[^\n]*`pose`[^\n]*`turn`[^\n]*`pitch`/);
  assert.match(output, /`frames`[^\n]*`pose`/);
  // The frames are one sheet drawn from the anchor and a pose template, no longer one image each.
  assert.match(skill, /姿态模板[^。\n]*一张|一张[^。\n]*姿态模板/);
  for (const name of ["actions", "views", "consistency"]) assert.doesNotMatch(await read(name), /每一帧都单独生成|逐帧生成|一帧一张/, `${name}.md no longer says frames are drawn one by one`);
  assert.match(await read("consistency"), /整表|一张表/);
  // Failure path: the back facing shares the skeleton, so the back step must not ask for a second one.
  const backStep = steps.find(step => /背面/.test(step.name));
  assert.match(backStep.rest, /`pose`[^。]*共用|共用[^。]*`pose`/);
});
