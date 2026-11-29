import test from "node:test";
import assert from "node:assert/strict";
import { isProjectId, isTaskId, isRequestId } from "../lib/ids.mjs";

test("user's projects, tasks and batch requests are recognized by the shapes the local service accepts", () => {
  // Given the ids each side issues, When the extension and the local service check them, Then the same shapes pass.
  assert.equal(isProjectId("a".repeat(64)), true);
  assert.equal(isTaskId("11111111-1111-4111-8111-111111111111"), true);
  // Task ids keep their loose legacy shape: any 36 lowercase hex digits and dashes.
  assert.equal(isTaskId("a".repeat(36)), true);
  for (const requestId of ["11111111-1111-4111-8111-111111111111", "batch_1", "x".repeat(100)]) assert.equal(isRequestId(requestId), true);
  // Failure branch: other lengths, cases, characters and types are refused.
  for (const value of ["A".repeat(64), "a".repeat(63), "g".repeat(64), "../secret", undefined, 1]) assert.equal(isProjectId(value), false);
  for (const value of ["A".repeat(36), "a".repeat(35), "../" + "a".repeat(33), null]) assert.equal(isTaskId(value), false);
  for (const value of ["", "x".repeat(101), "../x", "a b", {}]) assert.equal(isRequestId(value), false);
});
