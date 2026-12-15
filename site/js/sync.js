// 右上角「同步戰績」按鈕背後的流程：用使用者自己的 GitHub token 觸發排程（只跑戰友資料），等它部署完。
// 純函式（fetch、sleep、now 都由外面給），方便用假的 GitHub 測。
const API = "https://api.github.com/repos/LuXiaoMie1/coh3-advisor/actions/workflows/update-and-deploy.yml";

const fail = (code, message, url) => Object.assign(new Error(message), { code, url });

export async function syncSquad({ token, fetch, sleep, now = Date.now, onState = () => {}, pollMs = 5000, timeoutMs = 10 * 60 * 1000 }) {
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  const runs = async () => {
    const r = await fetch(`${API}/runs?event=workflow_dispatch&per_page=5`, { headers });
    if ([401, 403, 404].includes(r.status)) throw fail("auth", "token 被拒絕");
    if (!r.ok) throw fail("api", `GitHub 回應 ${r.status}`);
    return (await r.json()).workflow_runs || [];
  };

  onState("dispatching");
  const before = Math.max(0, ...(await runs()).map(r => r.id)); // 之後 id 比它大的就是這次觸發的
  const d = await fetch(`${API}/dispatches`, {
    method: "POST", headers, body: JSON.stringify({ ref: "main", inputs: { scope: "squad" } }),
  });
  if ([401, 403, 404].includes(d.status)) throw fail("auth", "token 被拒絕");
  if (!d.ok) throw fail("api", `GitHub 回應 ${d.status}`);

  const start = now();
  let last = "waiting";
  onState(last);
  while (now() - start < timeoutMs) {
    await sleep(pollMs);
    const run = (await runs()).filter(r => r.id > before).sort((a, b) => a.id - b.id)[0];
    if (!run) continue;
    if (run.status === "completed") {
      if (run.conclusion === "success") return { url: run.html_url };
      throw fail("failed", `同步失敗（${run.conclusion}）`, run.html_url);
    }
    if (run.status !== last) onState(last = run.status);
  }
  throw fail("timeout", "等太久了，稍後重新整理看看");
}
