import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { agentInput, runAgent, spriteOutputSchema } from "../bridge/agent.ts";
import { taskResources } from "../bridge/skill-resources.ts";
import { SPRITE_ACTION_PRESETS, SPRITE_PLAYBACKS } from "../lib/sprite.ts";
import { SPRITE_PLAYBACK_EVAL } from "./support/sprite-playback-eval.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillPath = join(root, ".agents/skills/sprite/SKILL.md");
const settings = { view: "platformer", action: "收伞甩水", frameCount: 4, style: "厚涂 Q 版" };
const frame = (name, contact = "ground") => ({ name, poseZh: `${name} 姿态`, poseEn: `${name} pose`, durationMs: 100, contact });
const plan = (overrides = {}) => ({
  title: "撑伞的邮差",
  observations: ["红色雨伞，伞骨八根", "邮差帽压低到眉上"],
  character: { anchorsZh: ["红色雨伞", "邮差帽"], anchorsEn: ["red umbrella", "mail cap"], palette: ["#1f3a5f", "#c0392b"], proportion: "约 3 头身" },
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

test("user's sprite skill ships with its four references and names itself sprite", async () => {
  // Given the release copy of the sprite skill, When an Agent loads it, Then it declares its name and links every reference it relies on.
  const skill = await readFile(skillPath, "utf8");
  assert.match(skill, /^---\nname: sprite\ndescription: \S.+\n---\n/);
  for (const name of ["views", "actions", "consistency", "transparency"]) {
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
  assert.deepEqual(Object.keys(references).sort(), ["references/actions.md", "references/consistency.md", "references/transparency.md", "references/views.md"]);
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

test("user gets an explicit failure when the Agent's sprite plan does not fit the settings", async () => {
  // Given plans that break a rule, When the reverse finishes, Then it fails with the broken rule named, never a partial plan.
  const runWith = value => runAgent({ run: async () => ({ text: typeof value === "string" ? value : JSON.stringify(value) }), mode: "sprite", sprite: settings,
    imagePath: "/photos/postman.png", skillPath, modelSettings: { model: "synthetic" } });
  await assert.rejects(runWith(plan({ frames: plan().frames.slice(0, 3) })), /精灵计划帧数与设置不符（应为 4 帧）/);
  await assert.rejects(runWith(plan({ frames: [frame("a"), { ...frame("b"), poseZh: "" }, frame("c"), frame("d")] })), /第 2 帧缺少姿态/);
  await assert.rejects(runWith(plan({ anchorPrompt: { zh: "[SUBJECT] 站立", en: "[SUBJECT] standing" } })), /精灵计划含未替换的 \[SUBJECT\]/);
  await assert.rejects(runWith(plan({ observations: "看过了" })), /结果格式错误：observations/);
  await assert.rejects(runWith("not json"), /精灵计划无效/);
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
  assert.deepEqual(Object.keys(frameSchema.properties).sort(), ["contact", "durationMs", "name", "poseEn", "poseZh"]);
  assert.deepEqual(frameSchema.properties.contact.enum, ["ground", "air"]);
  assert.equal(frameSchema.properties.durationMs.type, "integer");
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
});
