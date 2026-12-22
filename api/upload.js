import { handleUpload } from "@vercel/blob/client";
import {
  ALLOWED_MEDIA_TYPES,
  hasBlobToken,
  readJsonBody,
  sendNotConfigured,
  setNoStore
} from "./_shared.js";

export default async function handler(req, res) {
  if (!hasBlobToken()) {
    return sendNotConfigured(res);
  }

  setNoStore(res);

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const body = await readJsonBody(req);
    const jsonResponse = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async () => ({
        allowedContentTypes: ALLOWED_MEDIA_TYPES,
        maximumSizeInBytes: 500 * 1024 * 1024,
        addRandomSuffix: true
      }),
      onUploadCompleted: async () => {
        // State metadata is saved by the client via PUT /api/state immediately after upload
      }
    });
    return res.status(200).json(jsonResponse);
  } catch (error) {
    return res.status(400).json({ error: error?.message || "Could not authorize upload" });
  }
}
