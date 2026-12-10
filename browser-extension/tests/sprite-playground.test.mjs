import test from "node:test";
import assert from "node:assert/strict";
import { createPlayground, playgroundPlacement, setFps, setPaused, stepFrame, stepPlayground } from "../lib/sprite-playground.ts";

const bounds = { width: 800, height: 400 };
const ground = (durationMs = 100) => ({ durationMs, contact: "ground" });
const air = (durationMs = 100) => ({ durationMs, contact: "air" });
const none = {};
// Advance in small ticks, as an animation loop does.
const run = (state, keys, ms, tick = 10) => { for (let left = ms; left > 0; left -= tick) state = stepPlayground(state, keys, Math.min(tick, left)); return state; };
const near = (actual, expected, label, tolerance = 0.01) => assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} is not ${expected}`);

test("user sees the sprite standing still on its first frame in the middle of the stage", () => {
  const state = createPlayground({ view: "platformer", frames: [ground(), ground(), ground(), ground()], bounds });
  assert.equal(state.phase, "idle");
  assert.equal(state.frame, 0);
  assert.deepEqual([state.x, state.y, state.lift, state.facing], [400, 200, 0, 1]);
  assert.equal(stepPlayground(state, none, 1000).frame, 0, "idle does not animate");
});

test("user presses space and the action plays once, each frame for its own duration, then returns to idle", () => {
  // Given four frames of 80, 120, 100 and 60 ms, When space is pressed once, Then the frames show in order for their durations and the sprite comes back to idle.
  let state = createPlayground({ view: "platformer", frames: [ground(80), ground(120), ground(100), ground(60)], bounds });
  state = stepPlayground(state, { action: true }, 0);
  assert.equal(state.phase, "action");
  const seen = [];
  for (let t = 0; t < 360; t += 10) { seen.push(state.frame); state = stepPlayground(state, none, 10); }
  assert.deepEqual(seen, [...Array(8).fill(0), ...Array(12).fill(1), ...Array(10).fill(2), ...Array(6).fill(3)]);
  assert.equal(state.phase, "idle");
  assert.equal(state.frame, 0);
});

test("user holding or repeating space does not restart an action that is still playing", () => {
  // Given an action in progress, When space is pressed again, Then it keeps playing; When it has ended and space is pressed, Then it starts again.
  let state = stepPlayground(createPlayground({ view: "platformer", frames: [ground(), ground(), ground(), ground()], bounds }), { action: true }, 0);
  state = run(state, none, 150);
  state = stepPlayground(state, { action: true }, 10);
  assert.equal(state.frame, 1);
  state = run(state, none, 300);
  assert.equal(state.phase, "idle");
  state = stepPlayground(state, { action: true }, 0);
  assert.deepEqual([state.phase, state.frame], ["action", 0]);
});

test("user's jump lifts the sprite along a parabola across the air frames only", () => {
  // Given ground, air, air, ground frames of 100 ms and a 120 px jump, When space is pressed, Then the lift is 0 on the ground frames and peaks at 120 px halfway through the air frames.
  let state = stepPlayground(createPlayground({ view: "platformer", frames: [ground(), air(), air(), ground()], bounds, jumpHeight: 120 }), { action: true }, 0);
  const liftAt = ms => run(state, none, ms).lift;
  near(liftAt(50), 0, "anticipation");
  near(liftAt(100), 0, "take-off");
  near(liftAt(150), 90, "rising");
  near(liftAt(200), 120, "apex");
  near(liftAt(250), 90, "falling");
  near(liftAt(300), 0, "landing");
  near(liftAt(350), 0, "recovery");
});

test("user's action with separate air spans gives each span its own arc", () => {
  let state = stepPlayground(createPlayground({ view: "platformer", frames: [air(), ground(), air(), air(), ground()], bounds, jumpHeight: 100 }), { action: true }, 0);
  near(run(state, none, 50).lift, 100, "first apex");
  near(run(state, none, 150).lift, 0, "between");
  near(run(state, none, 300).lift, 100, "second apex");
});

test("user moves a platformer sprite left and right only, and it turns to face the way it walks", () => {
  // Given a platformer at 200 px/s, When right is held for 1 s, Then it moves 200 px right; When left is held, Then it faces left; up and down do nothing.
  let state = createPlayground({ view: "platformer", frames: [ground(), ground(), ground(), ground()], bounds, speed: 200 });
  state = run(state, { right: true }, 1000);
  assert.equal(state.phase, "move");
  near(state.x, 600, "x after right");
  state = run(state, { left: true, up: true }, 500);
  near(state.x, 500, "x after left");
  assert.equal(state.y, 200);
  assert.equal(state.facing, -1);
  state = run(state, { down: true }, 500);
  assert.deepEqual([state.phase, state.y], ["idle", 200]);
});

test("user moves a top-down or isometric sprite in four directions at the same speed diagonally", () => {
  for (const view of ["top-down", "isometric"]) {
    let state = createPlayground({ view, frames: [ground(), ground(), ground(), ground()], bounds, speed: 200 });
    state = run(state, { up: true }, 500);
    near(state.y, 100, `${view} up`);
    state = run(state, { down: true, right: true }, 1000);
    near(state.x, 400 + 200 / Math.SQRT2, `${view} diagonal x`, 0.1);
    near(state.y, 100 + 200 / Math.SQRT2, `${view} diagonal y`, 0.1);
    assert.equal(state.facing, 1);
  }
});

test("user cannot walk the sprite off the stage", () => {
  let state = createPlayground({ view: "top-down", frames: [ground(), ground(), ground(), ground()], bounds, speed: 400 });
  state = run(state, { left: true, up: true }, 5000);
  assert.deepEqual([state.x, state.y], [0, 0]);
  state = run(state, { right: true, down: true }, 5000);
  assert.deepEqual([state.x, state.y], [800, 400]);
});

test("user keeps moving while the action plays", () => {
  let state = stepPlayground(createPlayground({ view: "platformer", frames: [ground(), air(), air(), ground()], bounds, speed: 200 }), { action: true }, 0);
  state = run(state, { right: true }, 200);
  assert.equal(state.phase, "action");
  near(state.x, 440, "x during action");
});

test("user returning to a background tab finds the action finished, not stuck", () => {
  // Given an action in progress, When one long tick arrives, Then the action has ended on the ground.
  let state = stepPlayground(createPlayground({ view: "platformer", frames: [ground(), air(), air(), ground()], bounds }), { action: true }, 0);
  state = stepPlayground(state, none, 5000);
  assert.deepEqual([state.phase, state.frame, state.lift], ["idle", 0, 0]);
});

test("user sets a frame rate that overrides the planned durations", () => {
  // Given frames of different durations, When the rate is set to 10 fps, Then every frame shows for 100 ms; When it is cleared, Then the planned durations return.
  let state = setFps(createPlayground({ view: "platformer", frames: [ground(40), ground(300), ground(40), ground(40)], bounds }), 10);
  state = stepPlayground(state, { action: true }, 0);
  assert.equal(run(state, none, 150).frame, 1);
  assert.equal(run(state, none, 250).frame, 2);
  state = setFps(state, undefined);
  assert.equal(run(state, none, 150).frame, 1);
  assert.equal(run(state, none, 250).frame, 1);
});

test("user pauses and steps through the frames one at a time", () => {
  // Given a paused playground, When time passes, Then nothing moves; When stepping forward and back, Then the frame changes by one and wraps around.
  let state = setPaused(createPlayground({ view: "platformer", frames: [ground(), ground(), air(), ground()], bounds, speed: 200 }), true);
  state = stepPlayground(state, { right: true, action: true }, 1000);
  assert.deepEqual([state.frame, state.x, state.phase], [0, 400, "idle"]);
  state = stepFrame(state, 1);
  assert.equal(state.frame, 1);
  state = stepFrame(stepFrame(stepFrame(state, 1), 1), 1);
  assert.equal(state.frame, 0);
  state = stepFrame(state, -1);
  assert.equal(state.frame, 3);
  state = setPaused(state, false);
  assert.equal(state.paused, false);
});

test("user gets an explicit failure for a playground that cannot play", () => {
  // Given no frames, a broken frame, an unknown view or an out-of-range rate, When the playground is set up, Then it is refused with the reason.
  const frames = [ground(), ground(), ground(), ground()];
  assert.throws(() => createPlayground({ view: "platformer", frames: [], bounds }), /精灵没有可播放的帧/);
  assert.throws(() => createPlayground({ view: "platformer", frames: [ground(0), ...frames], bounds }), /第 1 帧时长无效/);
  assert.throws(() => createPlayground({ view: "platformer", frames: [...frames, { durationMs: 100, contact: "wall" }], bounds }), /第 5 帧接地状态无效/);
  assert.throws(() => createPlayground({ view: "side", frames, bounds }), /试玩视角无效/);
  assert.throws(() => setFps(createPlayground({ view: "platformer", frames, bounds }), 0), /帧率须为 1–60/);
  assert.throws(() => setFps(createPlayground({ view: "platformer", frames, bounds }), 61), /帧率须为 1–60/);
});

test("user: Given a sheet whose pivots sit at the feet, When the playground draws it in any view while the character walks to every edge and jumps, Then the whole frame stays on the stage at one usable size", () => {
  const stage = { width: 320, height: 240 };
  const sheets = [
    { pixelArt: false, cells: [0.94, 0.9, 0.9, 0.94].map((y, i) => ({ w: 256, h: 320, pivot: { x: i === 1 ? 0.45 : 0.5, y } })) },
    { pixelArt: true, cells: Array.from({ length: 4 }, () => ({ w: 32, h: 48, pivot: { x: 0.5, y: 1 } })) },
  ];
  for (const view of ["platformer", "isometric", "top-down"]) for (const { pixelArt, cells } of sheets) {
    const label = `${view}${pixelArt ? " pixel" : ""}`;
    let state = createPlayground({ view, frames: [ground(), air(150), air(150), ground()], bounds: stage });
    const seen = [state];
    const hold = (keys, ms) => { for (let left = ms; left > 0; left -= 20) { state = stepPlayground(state, keys, 20); seen.push(state); } };
    const jump = keys => { state = stepPlayground(state, { ...keys, action: true }, 0); seen.push(state); hold(keys, 700); };
    jump({});
    hold({ up: true, left: true }, 3000); jump({ up: true, left: true });
    hold({ down: true, right: true }, 3000); jump({ down: true, right: true });
    hold({ up: true, right: true }, 3000); hold({ down: true, left: true }, 3000);
    assert.ok(seen.some(item => item.lift > state.jumpHeight * 0.95), `${label}: the jump reaches its apex`);
    const scales = new Set();
    for (const item of seen) {
      const at = playgroundPlacement(item, cells, { pixelArt }), cell = cells[item.frame];
      scales.add(at.scale);
      const left = at.x - (item.facing === 1 ? cell.pivot.x : 1 - cell.pivot.x) * cell.w * at.scale, right = left + cell.w * at.scale;
      const top = at.y - cell.pivot.y * cell.h * at.scale, bottom = top + cell.h * at.scale;
      assert.ok(left >= -0.5 && right <= stage.width + 0.5 && top >= -0.5 && bottom <= stage.height + 0.5,
        `${label}: frame ${item.frame} at (${item.x}, ${item.y}) lift ${item.lift} is drawn over ${[left, top, right, bottom].map(Math.round)}`);
    }
    assert.equal(scales.size, 1, `${label}: every frame and position is drawn at one size`);
    const [scale] = scales;
    assert.ok(cells[0].h * scale >= stage.height / 3, `${label}: the character is drawn ${cells[0].h * scale}px tall`);
    if (pixelArt) assert.ok(Number.isInteger(scale), `${label}: pixel art keeps whole-pixel scaling, got ${scale}`);
    // Walking still moves the character on the stage.
    const place = keys => playgroundPlacement(run(createPlayground({ view, frames: [ground(), air(150), air(150), ground()], bounds: stage }), keys, 3000, 20), cells, { pixelArt });
    assert.ok(place({ left: true }).x < place({ right: true }).x, `${label}: left and right move apart`);
    if (view !== "platformer") assert.ok(place({ up: true }).y < place({ down: true }).y, `${label}: up and down move apart`);
  }
  // Failure path: a sheet whose cells do not match the playground's frames is refused, not drawn from the wrong cell.
  const state = createPlayground({ view: "platformer", frames: [ground(), ground()], bounds: stage });
  assert.throws(() => playgroundPlacement(state, sheets[0].cells.slice(0, 1), { pixelArt: false }), /帧/);
});
