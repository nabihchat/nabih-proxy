import { getStore } from "@netlify/blobs";

const ORIGIN = "https://nabihchat.github.io";
const PER_IP_DAY = 6;      // images per device/IP per day
const GLOBAL_DAY = 200;    // images per day for everyone
const EDIT_MODELS = ["black-forest-labs/flux.1-kontext-pro", "black-forest-labs/flux.2-klein-4b"];
const GEN_MODELS = ["tongyi-mai/z-image-turbo", "black-forest-labs/flux.1-schnell"];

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

  let fd;
  try { fd = await req.formData(); } catch { return json({ error: "bad_request" }, 400); }
  const prompt = String(fd.get("prompt") || "").trim().slice(0, 800);
  const image = fd.get("image");
  if (!prompt) return json({ error: "no_prompt" }, 400);
  if (image && (typeof image === "string" || image.size > 4_000_000 || !String(image.type).startsWith("image/")))
    return json({ error: "bad_image" }, 400);

  // rate limits (per device/IP per day, and global per day)
  const ip = context.ip || req.headers.get("x-nf-client-connection-ip") || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  const store = getStore("limits");
  const gk = "g-" + day, ik = "ip-" + day + "-" + (await sha(ip));
  const g = parseInt((await store.get(gk)) || "0", 10);
  const n = parseInt((await store.get(ik)) || "0", 10);
  if (g >= GLOBAL_DAY) return json({ error: "daily_global" }, 429);
  if (n >= PER_IP_DAY) return json({ error: "daily_ip", limit: PER_IP_DAY }, 429);

  let last = 0;
  for (const model of image ? EDIT_MODELS : GEN_MODELS) {
    try {
      let r;
      if (image) {
        const f = new FormData();
        f.append("model", model); f.append("prompt", prompt); f.append("image", image, "photo.jpg");
        r = await fetch("https://gen.pollinations.ai/v1/images/edits", { method: "POST", headers: { Authorization: "Bearer " + key }, body: f });
      } else {
        r = await fetch("https://gen.pollinations.ai/v1/images/generations", {
          method: "POST",
          headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({ model, prompt, size: "1024x1024", response_format: "b64_json" }),
        });
      }
      last = r.status;
      if (!r.ok) continue;
      const j = await r.json();
      const b = j && j.data && j.data[0] && j.data[0].b64_json;
      if (!b) continue;
      await store.set(gk, String(g + 1));
      await store.set(ik, String(n + 1));
      return json({ image: b, left: PER_IP_DAY - n - 1, model });
    } catch { last = 0; }
  }
  return json({ error: "providers_busy", status: last }, 502);
};

export const config = { path: "/api/img" };
