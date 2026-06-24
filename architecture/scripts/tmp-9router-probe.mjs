// Probe 9router local: verify key + list non-gh models + check composer pool routes
const KEY = process.env.K9 || "";
const BASE = "http://localhost:20128";

async function j(path, opts = {}) {
  const r = await fetch(BASE + path, {
    ...opts,
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", ...(opts.headers || {}) },
  });
  const txt = await r.text();
  let body; try { body = JSON.parse(txt); } catch { body = txt; }
  return { status: r.status, body };
}

(async () => {
  // 1. models
  const m = await j("/v1/models");
  if (m.status !== 200) { console.log("MODELS FAIL", m.status, JSON.stringify(m.body).slice(0, 200)); }
  else {
    const ids = m.body.data.map((x) => x.id);
    const combo = ids.filter((x) => !x.startsWith("gh/"));
    console.log(`MODELS ok | total=${ids.length} combo/non-gh=${combo.length}`);
    console.log(combo.join("\n"));
  }
  // 2. try a tiny chat against Executor combo (proves pool actually routes)
  console.log("\n=== chat probe: Executor ===");
  const c = await j("/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "Executor", messages: [{ role: "user", content: "reply with exactly: OK" }], max_tokens: 10 }),
  });
  if (c.status !== 200) console.log("CHAT FAIL", c.status, JSON.stringify(c.body).slice(0, 300));
  else console.log("CHAT ok ->", JSON.stringify(c.body.choices?.[0]?.message?.content || c.body).slice(0, 120));
})();
