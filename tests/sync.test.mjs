import { test } from "node:test";
import assert from "node:assert/strict";
import { syncSquad } from "../site/js/sync.js";

const RUNS = "https://api.github.com/repos/LuXiaoMie1/coh3-advisor/actions/workflows/update-and-deploy.yml/runs?event=workflow_dispatch&per_page=5";
const DISPATCH = "https://api.github.com/repos/LuXiaoMie1/coh3-advisor/actions/workflows/update-and-deploy.yml/dispatches";
const res = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const run = (id, status, conclusion = null) => ({ id, status, conclusion, html_url: `https://github.com/x/runs/${id}` });

// 假的 GitHub：runs 依序回傳 runLists 的每一項（用完停在最後一項）
function fakeGithub({ dispatchStatus = 204, runLists }) {
  const calls = [];
  let i = 0;
  const fetch = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url === DISPATCH) return res(dispatchStatus, {});
    if (url === RUNS) return res(200, { workflow_runs: runLists[Math.min(i++, runLists.length - 1)] });
    throw new Error("unexpected url " + url);
  };
  return { fetch, calls };
}
const noSleep = async () => {};

test("syncSquad dispatches a squad-only run and waits for the new run to succeed", async () => {
  const gh = fakeGithub({ runLists: [
    [run(100, "completed", "success")],                      // 按之前最新的一輪
    [run(100, "completed", "success")],                      // 新的還沒出現
    [run(101, "queued"), run(100, "completed", "success")],
    [run(101, "in_progress"), run(100, "completed", "success")],
    [run(101, "completed", "success"), run(100, "completed", "success")],
  ] });
  const states = [];
  const out = await syncSquad({ token: "T", fetch: gh.fetch, sleep: noSleep, onState: s => states.push(s) });

  assert.deepEqual(out, { url: "https://github.com/x/runs/101" });
  const d = gh.calls.find(c => c.url === DISPATCH);
  assert.equal(d.opts.method, "POST");
  assert.equal(d.opts.headers.Authorization, "Bearer T");
  assert.deepEqual(JSON.parse(d.opts.body), { ref: "main", inputs: { scope: "squad" } });
  assert.deepEqual(states, ["dispatching", "waiting", "queued", "in_progress"]);
});

test("syncSquad reports a rejected token as an auth error", async () => {
  for (const status of [401, 403, 404]) {
    const gh = fakeGithub({ dispatchStatus: status, runLists: [[run(100, "completed", "success")]] });
    await assert.rejects(syncSquad({ token: "bad", fetch: gh.fetch, sleep: noSleep }), e => e.code === "auth");
  }
});

test("syncSquad reports a failed run with its url", async () => {
  const gh = fakeGithub({ runLists: [[run(100, "completed", "success")], [run(101, "completed", "failure")]] });
  await assert.rejects(syncSquad({ token: "T", fetch: gh.fetch, sleep: noSleep }),
    e => e.code === "failed" && e.url === "https://github.com/x/runs/101");
});

test("syncSquad gives up after the timeout", async () => {
  const gh = fakeGithub({ runLists: [[run(100, "completed", "success")], [run(101, "in_progress")]] });
  let t = 0;
  await assert.rejects(
    syncSquad({ token: "T", fetch: gh.fetch, sleep: async ms => { t += ms; }, now: () => t, pollMs: 5000, timeoutMs: 20000 }),
    e => e.code === "timeout");
});
