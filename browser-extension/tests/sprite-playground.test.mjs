import test from "node:test";
import assert from "node:assert/strict";
import { createPlayground, playgroundPlacement, setFps, setPaused, setPlayback, stepFrame, stepPlayground } from "../lib/sprite-playground.ts";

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

test("user: Given a run cycle that plays while moving, When the user holds an arrow key, Then the frames cycle in order for their own durations and loop, the sprite stays on the ground and Space does nothing; When the key is released, Then it stands on the first frame", () => {
  // Frames of 80, 60, 70 (both feet off the ground) and 100 ms.
  let state = createPlayground({ view: "platformer", playback: "move", frames: [ground(80), ground(60), air(70), ground(100)], bounds });
  assert.equal(state.playback, "move");
  state = stepPlayground(state, { action: true }, 0);
  assert.deepEqual([state.phase, state.frame], ["idle", 0], "space does not play a moving loop at rest");
  state = stepPlayground(state, { right: true }, 0);
  assert.equal(state.phase, "move");
  const seen = [], lifts = new Set();
  for (let t = 0; t < 390; t += 10) { seen.push(state.frame); lifts.add(state.lift); state = stepPlayground(state, { right: true, action: t === 150 }, 10); }
  assert.deepEqual(seen, [...Array(8).fill(0), ...Array(6).fill(1), ...Array(7).fill(2), ...Array(10).fill(3), ...Array(8).fill(0)]);
  assert.deepEqual([...lifts], [0], "a run's airborne frame is not a jump");
  assert.equal(state.phase, "move");
  assert.ok(state.x > 400, "the sprite runs right");
  state = stepPlayground(state, none, 10);
  assert.deepEqual([state.phase, state.frame, state.lift], ["idle", 0, 0]);
  // Running the other way starts the cycle again from its first frame, facing left.
  state = stepPlayground(state, { left: true }, 0);
  assert.deepEqual([state.phase, state.frame, state.facing], ["move", 0, -1]);
});

test("user: Given a breathing loop, When no key is pressed, Then its frames cycle on their own and never lift; When the user walks or stops, Then the cycle carries on without restarting, and Space does nothing", () => {
  let state = createPlayground({ view: "isometric", playback: "loop", frames: [ground(), air(), ground(), ground()], bounds });
  const seen = [], lifts = new Set();
  for (let t = 0; t < 410; t += 10) { seen.push(state.frame); lifts.add(state.lift); state = stepPlayground(state, { action: t === 50 }, 10); }
  assert.deepEqual(seen, [...Array(10).fill(0), ...Array(10).fill(1), ...Array(10).fill(2), ...Array(10).fill(3), 0]);
  assert.deepEqual([...lifts], [0]);
  assert.equal(state.phase, "idle");
  state = run(state, none, 200);
  assert.equal(state.frame, 2);
  state = stepPlayground(state, { down: true }, 10);
  assert.deepEqual([state.phase, state.frame], ["move", 2]);
  assert.ok(state.y > 200, "the sprite walks down");
  state = stepPlayground(state, none, 10);
  assert.deepEqual([state.phase, state.frame], ["idle", 2], "stopping does not reset the loop");
});

test("user: Given a sprite planned before playback modes, When it is played, Then Space plays it once as before; When the user switches it to 移动循环 and back, Then it rests on its first frame each time; an unknown playback is refused", () => {
  let state = createPlayground({ view: "platformer", frames: [ground(), ground(), air(), ground()], bounds });
  assert.equal(state.playback, "once");
  state = run(stepPlayground(state, { action: true }, 0), none, 250);
  assert.deepEqual([state.phase, state.frame], ["action", 2]);
  assert.ok(state.lift > 0, "a one-off action still lifts its airborne frames");
  state = setPlayback(state, "move");
  assert.deepEqual([state.playback, state.phase, state.frame, state.lift], ["move", "idle", 0, 0]);
  state = run(state, { right: true }, 250);
  assert.equal(state.phase, "move");
  assert.equal(state.lift, 0);
  assert.ok(state.frame > 0, "holding the arrow plays the frames");
  state = setPlayback(state, "once");
  assert.deepEqual([state.playback, state.phase, state.frame], ["once", "idle", 0]);
  assert.throws(() => setPlayback(state, "run"), /播放方式无效/);
  assert.throws(() => createPlayground({ view: "platformer", playback: "run", frames: [ground()], bounds }), /播放方式无效/);
});

test("user: Given a looping sprite, When the frame rate changes mid-frame or the user pauses and steps, Then the loop keeps its place and a stepped airborne frame stays on the ground", () => {
  let state = createPlayground({ view: "platformer", playback: "loop", frames: [ground(), air(), ground(), ground()], bounds });
  state = run(state, none, 150);
  state = setFps(state, 20);
  assert.equal(state.frame, 1);
  assert.equal(stepPlayground(state, none, 20).frame, 1, "halfway through a 50 ms frame, 20 ms later it still shows");
  assert.equal(stepPlayground(state, none, 30).frame, 2);
  state = setPaused(state, true);
  assert.equal(stepPlayground(state, none, 1000).frame, 1, "a paused loop stays put");
  state = stepFrame(stepFrame(state, 1), -1);
  assert.deepEqual([state.frame, state.lift, state.paused], [1, 0, true]);
  state = setPaused(state, false);
  assert.equal(state.frame, 1, "resuming carries on from the stepped frame");
  assert.equal(stepPlayground(state, none, 10).frame, 1);
  // A one-off action still shows a stepped airborne frame at its height.
  const once = stepFrame(setPaused(createPlayground({ view: "platformer", frames: [ground(), air(), ground(), ground()], bounds }), true), 1);
  assert.ok(once.lift > 0);
});

test("user: Given a run cycle with airborne frames that plays while moving, When the playground places it, Then no room is kept for a jump, so it is drawn as large as an all-ground sheet", () => {
  const stage = { width: 320, height: 240 };
  const cells = Array.from({ length: 4 }, () => ({ w: 256, h: 320, pivot: { x: 0.5, y: 0.94 } }));
  const frames = [ground(), air(), ground(), air()];
  const scaleOf = (playback, list) => playgroundPlacement(createPlayground({ view: "platformer", playback, frames: list, bounds: stage }), cells, { pixelArt: false }).scale;
  const grounded = scaleOf("once", frames.map(() => ground()));
  assert.ok(scaleOf("once", frames) < grounded, "a one-off jump keeps room above for its arc");
  assert.equal(scaleOf("move", frames), grounded);
  assert.equal(scaleOf("loop", frames), grounded);
});

test("user: Given an isometric or top-down sprite with a back facing, When they walk up, Then it shows its back, and its front again when they walk down; walking sideways keeps the side, and turning never skips the cycle", () => {
  for (const view of ["isometric", "top-down"]) {
    let state = createPlayground({ view, frames: [ground(), air(), ground(), air()], bounds, playback: "move", back: true });
    assert.deepEqual([state.side, state.facing], ["front", 1], `${view} starts facing the front`);
    // Walking up shows the back; the run cycle is 140 ms in, on its second frame.
    state = run(state, { up: true }, 150);
    assert.deepEqual([state.side, state.facing, state.phase, state.frame], ["back", 1, "move", 1]);
    // Turning down mid-cycle shows the front on the very same frame, 10 ms later: the two cycles are in step.
    const before = state;
    state = stepPlayground(state, { down: true }, 10);
    assert.deepEqual([state.side, state.frame], ["front", 1]);
    near(state.elapsedMs, before.elapsedMs + 10, `${view} cycle time across the turn`);
    // Sideways only mirrors: the side shown is the last one walked.
    state = run(state, { left: true }, 30);
    assert.deepEqual([state.side, state.facing], ["front", -1]);
    state = run(state, { up: true, left: true }, 10);
    assert.deepEqual([state.side, state.facing], ["back", -1]);
    state = run(state, { right: true }, 10);
    assert.deepEqual([state.side, state.facing], ["back", 1]);
    state = run(state, { down: true, right: true }, 10);
    assert.deepEqual([state.side, state.facing], ["front", 1]);
    // Opposite keys cancel, standing still and switching the playback keep the side.
    state = run(state, { up: true }, 10);
    state = run(state, { up: true, down: true }, 10);
    assert.equal(state.side, "back");
    state = run(state, none, 50);
    assert.deepEqual([state.side, state.phase, state.frame], ["back", "idle", 0]);
    assert.equal(setPlayback(state, "once").side, "back");
    // A paused playground does not turn.
    assert.equal(stepPlayground(setPaused(state, true), { down: true }, 10).side, "back");
  }
});

test("user: Given a sprite without a back facing, When they walk up, Then it keeps showing its front as before; a back facing on 横版 is refused", () => {
  for (const view of ["isometric", "top-down", "platformer"]) {
    let state = createPlayground({ view, frames: [ground(), ground(), ground(), ground()], bounds, playback: "move" });
    assert.equal(state.side, "front");
    state = run(state, { up: true, left: true }, 100);
    assert.deepEqual([state.side, state.facing], ["front", -1], `${view} without a back facing`);
  }
  assert.throws(() => createPlayground({ view: "platformer", frames: [ground()], bounds, back: true }), /横版不提供背面朝向/);
});
