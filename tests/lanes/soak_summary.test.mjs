import test from "node:test";
import assert from "node:assert/strict";
import { failureType, soakSummary } from "./soak_summary.mjs";

test("failure types drop evidence and numbers so repeats count together", () => {
  const a = failureType('noise\nError: timed out waiting for bot 768 life 3 bomb kill: {"x":1}\n    at foo');
  const b = failureType('Error: timed out waiting for bot 769 life 12 bomb kill: {"x":2}');
  assert.equal(a, "timed out waiting for bot N life N bomb kill");
  assert.equal(a, b);
  assert.equal(failureType("TypeError: x is not a function"), "x is not a function");
  assert.equal(failureType("all good"), "no error line (see log)");
});

test("the summary reports a pass rate and failures by type, most common first", () => {
  const summary = soakSummary([{ ok: true }, { ok: false, failureType: "b" }, { ok: false, failureType: "a" },
    { ok: false, failureType: "a" }]);
  assert.deepEqual(summary, { runs: 4, passed: 1, passRate: 0.25, failureTypes: { a: 2, b: 1 } });
});
