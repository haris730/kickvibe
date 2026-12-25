// Keep the Preview API deployment in sync with the admin diagnostic UI.
const COOKIE = "kv_admin_session";
const SESSION_SECONDS = 8 * 60 * 60;
const encoder = new TextEncoder();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
}
function b64url(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromB64url(value) {
  const base = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base + "=".repeat((4 - base.length % 4) % 4);
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
}
function safeEqual(a, b) {
  const aa = encoder.encode(String(a || "")), bb = encoder.encode(String(b || ""));
  let diff = aa.length ^ bb.length;
  for (let i = 0; i < Math.max(aa.length, bb.length); i++) diff |= (aa[i] || 0) ^ (bb[i] || 0);
  return diff === 0;
}
async function hmac(value, secret) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}
function cookieValue(request) {
  const raw = request.headers.get("cookie") || "";
  const found = raw.split(";").map(x => x.trim()).find(x => x.startsWith(COOKIE + "="));
  return found ? decodeURIComponent(found.slice(COOKIE.length + 1)) : "";
}
async function makeSession(email, secret) {
  const payload = b64url(encoder.encode(JSON.stringify({ email, exp: Math.floor(Date.now()/1000) + SESSION_SECONDS })));
  return payload + "." + b64url(await hmac(payload, secret));
}
async function readSession(request, env) {
  if (!env.SESSION_SECRET) return null;
  const token = cookieValue(request);
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const expected = b64url(await hmac(parts[0], env.SESSION_SECRET));
  if (!safeEqual(expected, parts[1])) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64url(parts[0])));
    if (!data.email || data.exp < Math.floor(Date.now()/1000)) return null;
    return data;
  } catch { return null; }
}
function cookieHeader(value, maxAge = SESSION_SECONDS) {
  return `${COOKIE}=${encodeURIComponent(value)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}
function isSameOrigin(request) {
  const origin = request.headers.get("origin");
  return !origin || new URL(origin).host === new URL(request.url).host;
}
async function bodyJson(request) {
  try { return await request.json(); } catch { return null; }
}
function productOut(row) {
  return { id: row.id, name: row.name, category: row.category, gender: row.gender, sizes: JSON.parse(row.sizes_json || "[]"), price: row.price, oldPrice: row.old_price, badge: row.badge, images: JSON.parse(row.images_json || "[]"), desc: row.description, stock: row.stock, published: !!row.is_published };
}
function validProduct(p) {
  return p && typeof p.name === "string" && p.name.trim().length > 0 &&
    Number.isFinite(Number(p.price)) && Number(p.price) >= 0 &&
    Array.isArray(p.sizes) && Array.isArray(p.images) &&
    p.images.length <= 9 && p.sizes.length <= 20 &&
    p.images.every(x => typeof x === "string" && x.length <= 2048) &&
    p.sizes.every(x => String(x).length <= 12);
}
async function requireAdmin(request, env) {
  return await readSession(request, env);
}
async function handle(request, env) {
  if (!env.DB) return json({ error: "Database binding DB is not configured." }, 503);
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  const method = request.method;

  if (path === "/api/products" && method === "GET") {
    const { results } = await env.DB.prepare("SELECT * FROM products WHERE is_published=1 ORDER BY sort_order ASC, created_at DESC").all();
    return json(results.map(productOut), 200, { "cache-control": "public, max-age=60" });
  }
  if (path === "/api/admin/setup-status" && method === "GET") {
    const row = await env.DB.prepare("SELECT COUNT(*) AS total FROM admin_users").first();
    return json({ setupRequired: Number(row?.total || 0) === 0 });
  }
  if (path === "/api/admin/login-salt" && method === "GET") {
    const email = String(url.searchParams.get("email") || "").trim().toLowerCase();
    if (!email || email !== String(env.ADMIN_EMAIL || "").trim().toLowerCase()) return json({ error: "Invalid email." }, 404);
    const admin = await env.DB.prepare("SELECT password_salt FROM admin_users WHERE email=?").bind(email).first();
    return admin ? json({ salt: admin.password_salt }) : json({ error: "Admin account not found." }, 404);
  }
  if (path === "/api/admin/setup" && method === "POST") {
    if (!isSameOrigin(request)) return json({ error: "Origin rejected." }, 403);
    let setupStage = "read_input";
    try {
      const input = await bodyJson(request);
      setupStage = "check_database";
      const total = await env.DB.prepare("SELECT COUNT(*) AS total FROM admin_users").first();
      if (Number(total?.total || 0) !== 0) return json({ error: "Admin setup has already been completed." }, 409);
      if (!env.SESSION_SECRET) return json({ error: "Admin session secret is not configured." }, 503);
      if (!env.ADMIN_EMAIL || !env.ADMIN_SETUP_TOKEN || !safeEqual(input?.setupToken, env.ADMIN_SETUP_TOKEN)) return json({ error: "Setup code is incorrect." }, 403);
      const email = String(input?.email || "").trim().toLowerCase();
      if (email !== String(env.ADMIN_EMAIL).trim().toLowerCase()) return json({ error: "Use the authorized admin email." }, 400);
      setupStage = "validate_client_hash";
      const salt = String(input?.salt || "");
      const hash = String(input?.passwordHash || "");
      if (!/^[A-Za-z0-9_-]{20,30}$/.test(salt) || !/^[A-Za-z0-9_-]{40,50}$/.test(hash)) return json({ error: "Password security data invalid. Please retry." }, 400);
      setupStage = "save_admin_to_database";
      await env.DB.prepare("INSERT INTO admin_users (email,password_hash,password_salt) VALUES (?,?,?)").bind(email, hash, salt).run();
      setupStage = "create_login_session";
      const session = await makeSession(email, env.SESSION_SECRET);
      return json({ ok: true, email }, 200, { "set-cookie": cookieHeader(session) });
    } catch (error) {
      console.error("Kick Vibes admin setup failed", setupStage, error?.name || "Error");
      return json({ error: "Admin setup failed.", diagnostic: setupStage + ":" + (error?.name || "UnknownError") }, 500);
    }
  }
  if (path === "/api/admin/login" && method === "POST") {
    if (!isSameOrigin(request)) return json({ error: "Origin rejected." }, 403);
    if (!env.SESSION_SECRET || !env.ADMIN_EMAIL) return json({ error: "Admin secrets are not configured." }, 503);
    const input = await bodyJson(request);
    const email = String(input?.email || "").trim().toLowerCase();
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipHash = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(ip))));
    const now = Math.floor(Date.now()/1000);
    const attempt = await env.DB.prepare("SELECT attempts,locked_until FROM admin_login_attempts WHERE ip_hash=?").bind(ipHash).first();
    if (attempt && Number(attempt.locked_until) > now) return json({ error: "Too many attempts. Please wait 15 minutes." }, 429);
    const admin = await env.DB.prepare("SELECT * FROM admin_users WHERE email=?").bind(email).first();
    const submittedHash = String(input?.passwordHash || "");
    const valid = admin && email === String(env.ADMIN_EMAIL || "").toLowerCase() &&
      /^[A-Za-z0-9_-]{40,50}$/.test(submittedHash) && safeEqual(submittedHash, admin.password_hash);
    if (!valid) {
      const count = Number(attempt?.attempts || 0) + 1;
      const locked = count >= 6 ? now + 900 : 0;
      await env.DB.prepare("INSERT INTO admin_login_attempts (ip_hash,attempts,locked_until,updated_at) VALUES (?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(ip_hash) DO UPDATE SET attempts=excluded.attempts,locked_until=excluded.locked_until,updated_at=CURRENT_TIMESTAMP").bind(ipHash, count, locked).run();
      return json({ error: "Email ya password ghalat hai." }, 401);
    }
    await env.DB.prepare("DELETE FROM admin_login_attempts WHERE ip_hash=?").bind(ipHash).run();
    const session = await makeSession(email, env.SESSION_SECRET);
    return json({ ok: true, email }, 200, { "set-cookie": cookieHeader(session) });
  }
  if (path === "/api/admin/logout" && method === "POST") {
    if (!isSameOrigin(request)) return json({ error: "Origin rejected." }, 403);
    return json({ ok: true }, 200, { "set-cookie": cookieHeader("", 0) });
  }
  if (path === "/api/admin/session" && method === "GET") {
    const session = await requireAdmin(request, env);
    return session ? json({ authenticated: true, email: session.email }) : json({ authenticated: false }, 401);
  }

  if (path.startsWith("/api/admin/")) {
    if (!isSameOrigin(request) && method !== "GET") return json({ error: "Origin rejected." }, 403);
    const session = await requireAdmin(request, env);
    if (!session) return json({ error: "Login required." }, 401);

    if (path === "/api/admin/upload" && method === "POST") {
      if (!env.GITHUB_TOKEN) return json({ error: "Image upload abhi configure nahi hua. GitHub token secret set karein." }, 503);
      let form;
      try { form = await request.formData(); } catch { return json({ error: "Image file receive nahi hui." }, 400); }
      const file = form.get("file");
      if (!file || typeof file.arrayBuffer !== "function") return json({ error: "Pehle image select karein." }, 400);
      const allowed = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
      if (!allowed.has(file.type)) return json({ error: "Sirf JPG, PNG, WEBP ya GIF image upload karein." }, 400);
      if (file.size < 1 || file.size > 5 * 1024 * 1024) return json({ error: "Image size 5 MB se kam honi chahiye." }, 400);
      const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" })[file.type];
      const original = String(file.name || "product-image").replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "").slice(0, 45) || "product-image";
      const filename = Date.now() + "-" + crypto.randomUUID().slice(0, 8) + "-" + original + "." + ext;
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const content = btoa(binary);
      const githubUrl = "https://api.github.com/repos/haris730/kickvibe/contents/uploads/products/" + filename;
      const uploaded = await fetch(githubUrl, {
        method: "PUT",
        headers: {
          "authorization": "Bearer " + env.GITHUB_TOKEN,
          "accept": "application/vnd.github+json",
          "content-type": "application/json",
          "x-github-api-version": "2022-11-28"
        },
        body: JSON.stringify({ message: "Upload product image " + filename, content, branch: "product-images" })
      });
      const responseText = await uploaded.text();
      let result = {};
      try { result = responseText ? JSON.parse(responseText) : {}; } catch { result = {}; }
      if (!uploaded.ok) {
        const githubMessage = String(
          result?.message ||
          responseText ||
          uploaded.statusText ||
          "GitHub returned an empty error response"
        ).replace(/\s+/g, " ").slice(0, 240);
        const githubErrors = Array.isArray(result?.errors)
          ? result.errors.map(item => typeof item === "string" ? item : [item?.resource, item?.field, item?.code].filter(Boolean).join(" ")).filter(Boolean).join("; ").slice(0, 180)
          : "";
        const rateLimit = uploaded.headers.get("x-ratelimit-remaining");
        const diagnostic = [
          "GitHub HTTP " + uploaded.status + ": " + githubMessage,
          githubErrors ? "Details: " + githubErrors : "",
          rateLimit !== null ? "API requests remaining: " + rateLimit : ""
        ].filter(Boolean).join(" | ");
        console.error("Kick Vibes image upload failed", uploaded.status, githubMessage, githubErrors);
        return json({
          error: uploaded.status === 401 || uploaded.status === 403 ? "GitHub ne upload permission reject ki." : "GitHub par image upload nahi ho saki.",
          diagnostic
        }, 502);
      }
      let result = {};
      try { result = responseText ? JSON.parse(responseText) : {}; } catch { result = {}; }
      return json({ ok: true, url: "https://raw.githubusercontent.com/haris730/kickvibe/product-images/uploads/products/" + filename, name: filename }, 201);
    }

    if (path === "/api/admin/products" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT * FROM products ORDER BY created_at DESC").all();
      return json(results.map(productOut));
    }
    if (path === "/api/admin/products" && method === "POST") {
      const p = await bodyJson(request);
      if (!validProduct(p)) return json({ error: "Product details check karein." }, 400);
      const id = String(p.id || ("kv-" + crypto.randomUUID().slice(0,8))).slice(0,40);
      const slug = (p.name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,70) || id) + "-" + id;
      await env.DB.prepare("INSERT INTO products (id,name,slug,description,price,old_price,category,gender,sizes_json,images_json,stock,badge,is_published) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(id,p.name.trim(),slug,String(p.desc||"").slice(0,3000),Math.round(Number(p.price)),p.oldPrice?Math.round(Number(p.oldPrice)):null,String(p.category||"Sneakers"),String(p.gender||"Unisex"),JSON.stringify(p.sizes),JSON.stringify(p.images),Math.max(0,Math.round(Number(p.stock)||0)),String(p.badge||""),p.published?1:0).run();
      return json({ ok:true, id }, 201);
    }
    const match = path.match(/^\/api\/admin\/products\/([^/]+)$/);
    if (match && method === "PUT") {
      const p = await bodyJson(request);
      if (!validProduct(p)) return json({ error: "Product details check karein." }, 400);
      const id = decodeURIComponent(match[1]);
      const result = await env.DB.prepare("UPDATE products SET name=?,description=?,price=?,old_price=?,category=?,gender=?,sizes_json=?,images_json=?,stock=?,badge=?,is_published=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .bind(p.name.trim(),String(p.desc||"").slice(0,3000),Math.round(Number(p.price)),p.oldPrice?Math.round(Number(p.oldPrice)):null,String(p.category||"Sneakers"),String(p.gender||"Unisex"),JSON.stringify(p.sizes),JSON.stringify(p.images),Math.max(0,Math.round(Number(p.stock)||0)),String(p.badge||""),p.published?1:0,id).run();
      return json({ ok:true, changes:result.meta?.changes || 0 });
    }
    if (match && method === "DELETE") {
      const id = decodeURIComponent(match[1]);
      await env.DB.prepare("DELETE FROM products WHERE id=?").bind(id).run();
      return json({ ok:true });
    }
  }
  return json({ error: "Not found." }, 404);
}
export async function onRequest(context) {
  try { return await handle(context.request, context.env); }
  catch (error) { return json({ error: "Server error. Please try again.", detail: "Request could not be completed." }, 500); }
}
