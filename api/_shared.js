import { list, put } from "@vercel/blob";

export const STATE_PATHNAME = "mockup/state.json";

export const DEFAULT_SETTINGS = {
  time: "11:26",
  barFontSize: 14,
  battery: 17,
  signal: 4,
  roaming: true,
  wifi: true,
  notifs: true,
  charging: false,
  camera: true,
  mediaFit: "cover",
  mediaBg: "white",
  showTopBarOnVideo: false,
  videoPaused: false,
  videoMuted: true,
  videoLoop: true,
  videoRate: 1,
  restartNonce: 0
};

export const ALLOWED_MEDIA_TYPES = [
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-m4v",
  "video/ogg",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif"
];

export function hasBlobToken() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

export function setNoStore(res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
}

export function sendNotConfigured(res) {
  setNoStore(res);
  return res.status(503).json({
    configured: false,
    error: "Connect Vercel Blob storage in project settings"
  });
}

export function mergeKnownSettings(current, partial) {
  const merged = { ...DEFAULT_SETTINGS, ...(current || {}) };
  if (partial && typeof partial === "object") {
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (Object.prototype.hasOwnProperty.call(partial, key)) {
        merged[key] = partial[key];
      }
    }
  }
  return merged;
}

export async function readBlobState() {
  const { blobs } = await list({ prefix: STATE_PATHNAME, limit: 1 });
  const existing = blobs.find((item) => item.pathname === STATE_PATHNAME);
  if (!existing) {
    return { settings: { ...DEFAULT_SETTINGS }, media: null };
  }
  const res = await fetch(`${existing.url}?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) {
    return { settings: { ...DEFAULT_SETTINGS }, media: null };
  }
  const parsed = await res.json().catch(() => ({}));
  return {
    settings: mergeKnownSettings({}, parsed.settings),
    media: parsed.media && typeof parsed.media === "object" ? parsed.media : null
  };
}

export async function writeBlobState(state) {
  const payload = {
    settings: mergeKnownSettings({}, state.settings),
    media: state.media && typeof state.media === "object" ? state.media : null
  };
  await put(STATE_PATHNAME, JSON.stringify(payload), {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 0
  });
  return payload;
}

export async function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const text = Buffer.concat(chunks).toString("utf-8").trim();
  return text ? JSON.parse(text) : {};
}
