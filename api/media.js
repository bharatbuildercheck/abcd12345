import path from "node:path";
import { del, put } from "@vercel/blob";
import {
  hasBlobToken,
  readBlobState,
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
    if (req.method === "POST") {
      const contentType = String(req.headers["content-type"] || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      if (!(contentType.startsWith("image/") || contentType.startsWith("video/"))) {
        return res.status(400).json({ error: "Only image/* and video/* uploads are allowed" });
      }

      const chunks = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      }
      const buffer = Buffer.concat(chunks);
      if (buffer.length === 0) {
        return res.status(400).json({ error: "Empty upload body" });
      }

      const rawName = String(req.headers["x-file-name"] || "");
      const safeName = rawName
        ? path.basename(decodeURIComponent(rawName))
        : (contentType.startsWith("video/") ? "video" : "image");
      const kind = contentType.startsWith("video/") ? "video" : "image";
      const blob = await put(`mockup/${safeName}`, buffer, {
        access: "public",
        addRandomSuffix: true,
        contentType
      });

      const current = await readBlobState();
      if (current.media && current.media.url && current.media.url !== blob.url) {
        await del(current.media.url).catch(() => {});
      }

      const media = {
        url: blob.url,
        kind,
        name: safeName,
        mimeType: contentType,
        size: buffer.length,
        updatedAt: Date.now()
      };
      await writeBlobState({ settings: current.settings, media });
      return res.status(200).json({ media });
    }

    if (req.method === "DELETE") {
      const current = await readBlobState();
      if (current.media && current.media.url) {
        await del(current.media.url).catch(() => {});
      }
      await writeBlobState({ settings: current.settings, media: null });
      return res.status(200).json({ ok: true });
    }

    res.setHeader("Allow", "POST, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (error) {
    return res.status(500).json({ error: error?.message || "Media request failed" });
  }
}
