/**
 * Vercel Serverless API for Vox Studio Pro — Reseller Demo & Management Portal
 * Shows ONLY reseller-tagged keys (never Direct or Admin keys).
 *
 * Required Vercel Environment Variables:
 *   GIST_ID           : Cloud Gist ID containing vox_licenses.json
 *   GITHUB_TOKEN      : GitHub token with gist read+write permission
 *   RESELLER_PASSCODE : Passcode to unlock the portal
 *   RESELLER_TAG      : Tag filter (default "Reseller"; matches all non-Direct keys if set to "Reseller" or "*")
 *   FISH_POOL_KEYS    : Comma-separated pool of Fish Audio API keys
 *   GROQ_POOL_KEYS    : Comma-separated pool of Groq API keys
 */

const DEMO_HOURS = 5;
const SECRET_SALT = "VoxStudioProSecretSalt2026_ArhumVIP";

function encryptSecret(plainText) {
  const clean = String(plainText || "").trim();
  if (!clean) return "";
  const saltBytes = Buffer.from(SECRET_SALT, "utf8");
  const plainBytes = Buffer.from(clean, "utf8");
  const xored = Buffer.alloc(plainBytes.length);
  for (let i = 0; i < plainBytes.length; i++) {
    xored[i] = plainBytes[i] ^ saltBytes[i % saltBytes.length];
  }
  return xored.toString("base64");
}

function pickRandom(list, count) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, Math.min(count, arr.length));
}

function makeVipKey() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const seg = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return `VIP-${seg()}-${seg()}-${seg()}`;
}

function isResellerKey(rec, targetTag) {
  if (!rec || rec.role === "admin") return false;
  const tag = String(rec.reseller_tag || "Direct").trim();
  if (!tag || tag.toLowerCase() === "direct") return false;
  const tl = tag.toLowerCase();
  const t = String(targetTag || "Reseller").trim().toLowerCase();
  if (t === "*" || t === "reseller" || t === "all") return true;
  if (t === "rehmat tools by saqib" && tl === "reseller") return true;
  return tl === t;
}

async function fetchGist(env) {
  const res = await fetch(`https://api.github.com/gists/${env.GIST_ID}`, {
    headers: {
      Authorization: `token ${env.GITHUB_TOKEN}`,
      "User-Agent": "vox-reseller-portal",
      Accept: "application/vnd.github.v3+json",
    },
  });
  if (!res.ok) throw new Error("Failed to read cloud store.");
  const gist = await res.json();
  const content = gist?.files?.["vox_licenses.json"]?.content || "{}";
  const data = JSON.parse(content);
  return { rawData: data, keys: data.keys || {} };
}

async function saveGist(env, rawData, keys) {
  rawData.keys = keys;
  const res = await fetch(`https://api.github.com/gists/${env.GIST_ID}`, {
    method: "PATCH",
    headers: {
      Authorization: `token ${env.GITHUB_TOKEN}`,
      "User-Agent": "vox-reseller-portal",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      files: {
        "vox_licenses.json": { content: JSON.stringify(rawData, null, 2) },
      },
    }),
  });
  if (!res.ok) throw new Error("Failed to save cloud store.");
}

function purgeExpiredDemos(keys, nowSec) {
  let purged = 0;
  for (const [k, rec] of Object.entries(keys)) {
    if (rec && rec.is_demo && rec.expires_at && nowSec > Number(rec.expires_at)) {
      delete keys[k];
      purged++;
    }
  }
  return purged;
}

function envPassOk(input, expected) {
  if (!expected) return true;
  return String(input || "") === String(expected);
}

function resolveReseller(inputPass, env) {
  const pass = String(inputPass || "").trim();
  if (!pass) return null;
  // 1) Multi-reseller map (JSON OR simple "code:Name,code2:Name2")
  if (env.RESELLER_ACCOUNTS) {
    const raw = String(env.RESELLER_ACCOUNTS).trim();
    try {
      const cleaned = raw.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
      const map = JSON.parse(cleaned);
      if (map && typeof map === "object") {
        for (const [k, v] of Object.entries(map)) {
          if (String(k).trim() === pass) return String(v || "Reseller").trim();
        }
      }
    } catch (e) {
      // Fallback parser for "code1:Name 1,code2:Name 2"
      for (const pair of raw.split(",")) {
        const idx = pair.indexOf(":");
        if (idx > 0) {
          const k = pair.slice(0, idx).replace(/["'{}\s]/g, "").trim();
          const v = pair.slice(idx + 1).replace(/["'{}]/g, "").trim();
          if (k === pass && v) return v;
        }
      }
    }
  }
  // 2) Fallback single-reseller mode (backward-compatible)
  if (!env.RESELLER_PASSCODE || pass === String(env.RESELLER_PASSCODE).trim()) {
    return String(env.RESELLER_TAG || "Reseller").trim();
  }
  return null;
}

export default async function handler(req, res) {
  const env = process.env;
  const passcode = req.headers["x-reseller-pass"] || req.body?.passcode || "";
  const resellerTag = resolveReseller(passcode, env);
  if (!resellerTag) {
    return res.status(401).json({ ok: false, error: "Invalid reseller passcode." });
  }
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    const { rawData, keys } = await fetchGist(env);
    const rp = rawData._reseller_portal || { last_seen: 0, tag: resellerTag, stats: { created: 0, auto_deleted: 0, manual_deleted: 0 }, events: [] };
    rp.stats = rp.stats || { created: 0, auto_deleted: 0, manual_deleted: 0 };
    rp.events = Array.isArray(rp.events) ? rp.events : [];
    const logRp = (action, detail) => {
      rp.events.push({ ts: nowSec, action, tag: resellerTag, detail: `[${resellerTag}] ${detail}` });
      if (rp.events.length > 40) rp.events = rp.events.slice(-40);
    };
    const purged = purgeExpiredDemos(keys, nowSec);
    if (purged > 0) {
      rp.stats.auto_deleted = (rp.stats.auto_deleted || 0) + purged;
      logRp("auto_expired", `${purged} demo key(s) auto-deleted after 5h`);
    }
    rp.last_seen = nowSec;
    rp.tag = resellerTag;
    rawData._reseller_portal = rp;

    if (req.method === "GET") {
      await saveGist(env, rawData, keys);
      const list = Object.entries(keys)
        .filter(([, v]) => isResellerKey(v, resellerTag))
        .map(([key, v]) => ({
          key,
          username: v.username || "Test",
          is_demo: Boolean(v.is_demo),
          reseller_tag: v.reseller_tag || resellerTag,
          device_id: v.device_id || (Array.isArray(v.device_ids) && v.device_ids[0]) || "",
          expires_at: Number(v.expires_at || 0),
          left_sec: v.expires_at ? Math.max(0, Number(v.expires_at) - nowSec) : 0,
          words: Number(v.analytics?.total_words || 0),
          vos: Number(v.analytics?.total_voiceovers || 0),
          srts: Number(v.analytics?.total_srts || 0),
          clones: v.cloned_voices && typeof v.cloned_voices === "object" ? Object.keys(v.cloned_voices).length : Number(v.analytics?.active_clones || 0),
          status: v.status || "active",
        }))
        .sort((a, b) => (b.is_demo - a.is_demo) || (b.expires_at - a.expires_at));

      const demoCount = list.filter((d) => d.is_demo).length;
      return res.status(200).json({ ok: true, resellerTag, nextName: `Test ${demoCount + 1}`, demos: list, purged });
    }

    if (req.method === "POST") {
      const parsePool = (raw, prefix, minLen) => {
        const seen = new Set();
        return String(raw || "")
          .split(/[\s,;\r\n]+/)
          .map((s) => s.replace(/^["'`]+|["'`]+$/g, "").trim())
          .filter((s) => s.startsWith(prefix) && s.length >= minLen && !seen.has(s) && seen.add(s));
      };
      const fishPool = parsePool(env.FISH_POOL_KEYS, "sk-fish-", 16);
      const groqPool = parsePool(env.GROQ_POOL_KEYS, "gsk_", 20);
      const pickedFish = pickRandom(fishPool, 3);
      const pickedGroq = pickRandom(groqPool, 3);

      const demoCount = Object.values(keys).filter((v) => v && v.is_demo && isResellerKey(v, resellerTag)).length;
      const username = String(req.body?.username || "").trim() || `Test ${demoCount + 1}`;
      let newKey = makeVipKey();
      while (keys[newKey]) newKey = makeVipKey();

      keys[newKey] = {
        key: newKey,
        username,
        role: "user",
        status: "active",
        is_demo: true,
        reseller_tag: resellerTag === "*" ? "Reseller" : resellerTag,
        show_support: false,
        max_devices: 1,
        max_clones: 2,
        expiry_days: 0,
        expires_at: nowSec + DEMO_HOURS * 3600,
        created_at: nowSec,
        device_id: "",
        device_ids: [],
        assigned_api_keys_enc: pickedFish.map(encryptSecret).filter(Boolean),
        assigned_api_key_enc: pickedFish[0] ? encryptSecret(pickedFish[0]) : "",
        groq_api_keys_enc: pickedGroq.map(encryptSecret).filter(Boolean),
        groq_api_key_enc: pickedGroq[0] ? encryptSecret(pickedGroq[0]) : "",
        analytics: {
          total_voiceovers: 0,
          single_voiceovers: 0,
          bulk_voiceovers: 0,
          edge_voiceovers: 0,
          total_srts: 0,
          total_errors: 0,
          total_words: 0,
          total_chars: 0,
          daily: {},
          events: [],
        },
      };

      rp.stats.created = (rp.stats.created || 0) + 1;
      logRp("demo_created", `Created ${username} (${newKey})`);
      rawData._reseller_portal = rp;
      await saveGist(env, rawData, keys);
      return res.status(200).json({
        ok: true,
        key: newKey,
        username,
        expires_at: keys[newKey].expires_at,
        hours: DEMO_HOURS,
        resellerTag,
        fish_slots: pickedFish.length,
        groq_slots: pickedGroq.length,
      });
    }

    if (req.method === "PATCH") {
      const targetKey = String(req.body?.key || "").trim().toUpperCase();
      const action = String(req.body?.action || "").trim();
      const rec = keys[targetKey];
      if (!rec || !isResellerKey(rec, resellerTag)) {
        return res.status(404).json({ ok: false, error: "Reseller key not found." });
      }
      if (action === "reset_hwid") {
        rec.device_id = "";
        rec.device_ids = [];
      } else if (action === "clear_clones") {
        rec.cloned_voices = {};
        rec.analytics = rec.analytics || {};
        rec.analytics.active_clones = 0;
      } else if (action === "force_logout") {
        rec.force_logout_at = nowSec;
      } else if (action === "toggle_suspend") {
        rec.status = rec.status === "suspended" ? "active" : "suspended";
      } else {
        return res.status(400).json({ ok: false, error: "Unknown action." });
      }
      logRp(action, `${action} on ${targetKey}`);
      rawData._reseller_portal = rp;
      await saveGist(env, rawData, keys);
      return res.status(200).json({ ok: true, key: targetKey, action, status: rec.status });
    }

    if (req.method === "DELETE") {
      const targetKey = String(req.body?.key || req.query?.key || "").trim().toUpperCase();
      const rec = keys[targetKey];
      if (!rec || !isResellerKey(rec, resellerTag)) {
        return res.status(404).json({ ok: false, error: "Reseller key not found." });
      }
      delete keys[targetKey];
      rp.stats.manual_deleted = (rp.stats.manual_deleted || 0) + 1;
      logRp("deleted", `Deleted ${targetKey}`);
      rawData._reseller_portal = rp;
      await saveGist(env, rawData, keys);
      return res.status(200).json({ ok: true, deleted: targetKey });
    }

    return res.status(405).json({ ok: false, error: "Method not allowed" });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message || "Server error" });
  }
}
