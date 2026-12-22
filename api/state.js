import { del } from "@vercel/blob";
import {
  hasBlobToken,
  mergeKnownSettings,
  readBlobState,
  readJsonBody,
  sendNotConfigured,
  setNoStore,
  writeBlobState
} from "./_shared.js";

export default async function handler(req, res) {
  if (!hasBlobToken()) {
    return sendNotConfigured(res);
  }

  setNoStore(res);

  try {
    if (req.method === "GET") {
      const state = await readBlobState();
      return res.status(200).json({
        backend: "vercel-blob",
        settings: state.settings,
        media: state.media
      });
    }

    if (req.method === "PUT") {
      const body = await readJsonBody(req);
      const current = await readBlobState();
      const hasSettingsObj = body && typeof body.settings === "object" && body.settings !== null;
      const nextSettings = mergeKnownSettings(current.settings, hasSettingsObj ? body.settings : body);

      let nextMedia = current.media;
      if (body && Object.prototype.hasOwnProperty.call(body, "media")) {
        const incoming = body.media;
        if (incoming === null) {
          if (current.media && current.media.url) {
            await del(current.media.url).catch(() => {});
          }
          nextMedia = null;
        } else if (incoming && typeof incoming === "object" && typeof incoming.url === "string") {
          if (current.media && current.media.url && current.media.url !== incoming.url) {
            await del(current.media.url).catch(() => {});
          }
          nextMedia = {
            url: incoming.url,
            kind: incoming.kind === "video" ? "video" : "image",
            name: String(incoming.name || (incoming.kind === "video" ? "video" : "image")),
            mimeType: String(incoming.mimeType || ""),
            size: Number(incoming.size) || 0,
            updatedAt: Number(incoming.updatedAt) || Date.now()
          };
        }
      }

      const saved = await writeBlobState({ settings: nextSettings, media: nextMedia });
      return res.status(200).json({
        backend: "vercel-blob",
        settings: saved.settings,
        media: saved.media
      });
    }

    res.setHeader("Allow", "GET, PUT");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (error) {
    return res.status(500).json({ error: error?.message || "State request failed" });
  }
}
