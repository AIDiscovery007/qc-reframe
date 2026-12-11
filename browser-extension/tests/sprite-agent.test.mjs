import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { agentInput, runAgent, spriteBackOutputSchema, spriteOutputSchema } from "../bridge/agent.ts";
import { taskResources } from "../bridge/skill-resources.ts";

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
  assert.deepEqual(Object.keys(frontOnly.sprite.frames[0]).sort(), ["contact", "durationMs", "name", "poseEn", "poseZh"]);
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
