import { getStore } from "@netlify/blobs";

const ORIGIN = "https://nabihchat.github.io";
const PER_IP_DAY = 300;    // chat requests per IP per day
const GLOBAL_DAY = 6000;   // chat requests per day for everyone
const ALLOWED = ["openai", "openai/gpt-5.4-nano", "deepseek/deepseek-v4.1-flash"];
const FALLBACK = ["openai/gpt-5.4-nano", "openai"];

const cors = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Vary": "Origin",
};
const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function sha(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].slice(0, 8).map((x) => x.toString(16).padStart(2, "0")).join("");
}

export default async (req, context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (req.headers.get("origin") !== ORIGIN) return json({ error: "origin" }, 403);
  const key = Netlify.env.get("POLLEN_KEY");
  if (!key) return json({ error: "not_configured" }, 503);

  let body;
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const messages = Array.isArray(body.messages) ? body.messages : null;
  if (!messages || !messages.length || JSON.stringify(messages).length > 120000) return json({ error: "bad_request" }, 400);
  const clean = messages.map((m) => ({ role: ["system", "user", "assistant"].includes(m.role) ? m.role : "user", content: String(m.content || "") }));
  const want = ALLOWED.includes(body.model) ? body.model : "openai";

  const ip = context.ip || req.headers.get("x-nf-client-connection-ip") || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  const store = getStore("limits");
  const gk = "cg-" + day, ik = "cip-" + day + "-" + (await sha(ip));
  const [g, n] = await Promise.all([store.get(gk), store.get(ik)]).then((a) => a.map((x) => parseInt(x || "0", 10)));
  if (g >= GLOBAL_DAY) return json({ error: "daily_global" }, 429);
  if (n >= PER_IP_DAY) return json({ error: "daily_ip", limit: PER_IP_DAY }, 429);
  await Promise.all([store.set(gk, String(g + 1)), store.set(ik, String(n + 1))]);

  for (const model of [want, ...FALLBACK.filter((m) => m !== want)]) {
    try {
      const r = await fetch("https://gen.pollinations.ai/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        body: JSON.stringify({ model, stream: true, messages: clean }),
        signal: AbortSignal.timeout(25000),
      });
      if (r.ok && r.body) {
        return new Response(r.body, { status: 200, headers: { ...cors, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Model": model } });
      }
    } catch {}
  }
  return json({ error: "providers_busy" }, 503);
};

export const config = { path: "/api/chat" };
