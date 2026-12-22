(() => {
  const SETTINGS_KEY = "mobileMockupStateV1";
  const MEDIA_PING_KEY = "mobileMockupMediaPingV1";
  const CHANNEL_NAME = "mobile-mockup-sync";
  const DB_NAME = "mobileMockupDB";
  const STORE_NAME = "media";
  const MEDIA_KEY = "active";
  const MAX_DIRECT_UPLOAD_BYTES = 4 * 1024 * 1024;

  const DEFAULT_BAR_STATE = {
    time: "11:26",
    barFontSize: 14,
    battery: 17,
    signal: 4,
    roaming: true,
    wifi: true,
    notifs: true,
    charging: false,
    camera: true
  };

  const DEFAULT_MEDIA_SETTINGS = {
    mediaFit: "cover",
    mediaBg: "white",
    showTopBarOnVideo: false,
    videoPaused: false,
    videoMuted: true,
    videoLoop: true,
    videoRate: 1,
    restartNonce: 0
  };

  const channel = typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel(CHANNEL_NAME)
    : null;

  let backendMode = "unknown"; // "vercel-blob" | "sqlite" | "unconfigured" | "local" | "unknown"
  let lastSnapshotSig = "";
  let syncStarted = false;
  let pollTimer = null;
  let eventSource = null;

  function openDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function loadSettings() {
    let saved = {};
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        saved = JSON.parse(raw) || {};
      }
    } catch {
      saved = {};
    }
    return {
      ...DEFAULT_BAR_STATE,
      ...DEFAULT_MEDIA_SETTINGS,
      ...saved
    };
  }

  function writeLocalSettings(settings) {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }

  function computeSignature(settings, media) {
    return JSON.stringify({
      settings,
      media: media ? { url: media.url, updatedAt: media.updatedAt } : null
    });
  }

  function canUseRemoteSettings() {
    return backendMode === "vercel-blob" || backendMode === "sqlite" || backendMode === "unknown";
  }

  function sendRemoteSettings(partial) {
    if (!canUseRemoteSettings()) {
      return Promise.resolve();
    }
    return fetch("/api/state", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(partial),
      keepalive: true
    })
      .then((res) => {
        if (res.ok) {
          return res.json().then((data) => {
            if (data && data.backend) {
              backendMode = data.backend;
            }
            if (data && data.settings) {
              lastSnapshotSig = computeSignature(data.settings, data.media || null);
            }
          });
        }
        if (res.status === 503) {
          backendMode = "unconfigured";
        }
      })
      .catch(() => {
        // Ignore transient offline / static errors
      });
  }

  function saveSettings(partial) {
    const merged = {
      ...loadSettings(),
      ...partial
    };
    writeLocalSettings(merged);
    if (channel) {
      channel.postMessage({ type: "settings", settings: merged });
    }
    sendRemoteSettings(partial);
    return merged;
  }

  async function saveSettingsAsync(partial) {
    const merged = {
      ...loadSettings(),
      ...partial
    };
    writeLocalSettings(merged);
    if (channel) {
      channel.postMessage({ type: "settings", settings: merged });
    }
    await sendRemoteSettings(partial);
    return merged;
  }

  function pingMediaStorage(type) {
    try {
      localStorage.setItem(MEDIA_PING_KEY, JSON.stringify({ type, ts: Date.now() }));
    } catch {
      // Ignore storage errors
    }
    if (channel) {
      channel.postMessage({ type });
    }
  }

  async function readIndexedDBMedia() {
    try {
      const db = await openDB();
      const record = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).get(MEDIA_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      db.close();
      if (!record) return null;
      let blob = null;
      if (record.buffer instanceof ArrayBuffer) {
        blob = new Blob([record.buffer], {
          type: record.type || (record.kind === "video" ? "video/mp4" : "image/png")
        });
      } else if (record.blob) {
        blob = record.blob;
      }
      if (!blob) return null;
      return {
        url: URL.createObjectURL(blob),
        kind: record.kind,
        name: record.name || record.kind,
        mimeType: record.type || blob.type || "",
        isObjectUrl: true
      };
    } catch {
      return null;
    }
  }

  async function saveIndexedDBMedia(file, kind, name, mimeType) {
    const buffer = await file.arrayBuffer();
    const db = await openDB();
    const record = {
      buffer,
      kind,
      name,
      type: mimeType,
      updatedAt: Date.now()
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(record, MEDIA_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    pingMediaStorage("media-updated");
    const blob = new Blob([buffer], { type: mimeType });
    return {
      url: URL.createObjectURL(blob),
      kind,
      name,
      mimeType,
      isObjectUrl: true
    };
  }

  async function clearIndexedDBMedia() {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(MEDIA_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Ignore IndexedDB errors
    }
  }

  async function fetchState() {
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        backendMode = data.backend === "vercel-blob" ? "vercel-blob" : "sqlite";
        const mergedSettings = {
          ...DEFAULT_BAR_STATE,
          ...DEFAULT_MEDIA_SETTINGS,
          ...(data.settings || {})
        };
        writeLocalSettings(mergedSettings);
        const media = data.media
          ? { ...data.media, isObjectUrl: false }
          : null;
        lastSnapshotSig = computeSignature(mergedSettings, media);
        return { backend: backendMode, settings: mergedSettings, media };
      }
      if (res.status === 503) {
        backendMode = "unconfigured";
        const settings = loadSettings();
        const media = await readIndexedDBMedia();
        return { backend: "unconfigured", settings, media };
      }
    } catch {
      // Fallback to local storage + IndexedDB
    }
    backendMode = "local";
    const settings = loadSettings();
    const media = await readIndexedDBMedia();
    return { backend: "local", settings, media };
  }

  async function uploadToVercelBlob(file, kind, name, mimeType) {
    // 1. Direct client upload (supports large videos up to 500 MB)
    try {
      const clientMod = await import("https://esm.sh/@vercel/blob@2.9.0/client");
      const blob = await clientMod.upload(`mockup/${name}`, file, {
        access: "public",
        handleUploadUrl: "/api/upload"
      });
      const media = {
        url: blob.url,
        kind,
        name,
        mimeType,
        size: file.size || 0,
        updatedAt: Date.now()
      };
      const stateRes = await fetch("/api/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ media })
      });
      if (!stateRes.ok) {
        throw new Error("Could not save media metadata");
      }
      pingMediaStorage("media-updated");
      return { ...media, isObjectUrl: false };
    } catch (clientErr) {
      // 2. Fallback direct server upload for small files (<= 4 MB)
      if ((file.size || 0) <= MAX_DIRECT_UPLOAD_BYTES) {
        const res = await fetch("/api/media", {
          method: "POST",
          headers: {
            "Content-Type": mimeType,
            "X-File-Name": encodeURIComponent(name)
          },
          body: file
        });
        if (res.ok) {
          const data = await res.json();
          pingMediaStorage("media-updated");
          return { ...data.media, isObjectUrl: false };
        }
      }
      throw clientErr;
    }
  }

  async function saveMediaFile(file) {
    const kind = file.type && file.type.startsWith("video/") ? "video" : "image";
    const name = file.name || kind;
    const mimeType = file.type || (kind === "video" ? "video/mp4" : "image/png");

    if (backendMode === "unknown") {
      await fetchState();
    }

    if (backendMode === "vercel-blob") {
      return uploadToVercelBlob(file, kind, name, mimeType);
    }

    if (backendMode === "sqlite") {
      const res = await fetch("/api/media", {
        method: "POST",
        headers: {
          "Content-Type": mimeType,
          "X-File-Name": encodeURIComponent(name)
        },
        body: file
      });
      if (res.ok) {
        const data = await res.json();
        pingMediaStorage("media-updated");
        return {
          url: data.media.url,
          kind: data.media.kind,
          name: data.media.name,
          mimeType: data.media.mimeType,
          isObjectUrl: false
        };
      }
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || "Upload rejected");
    }

    // Fallback when running statically or Vercel Blob is not yet connected
    return saveIndexedDBMedia(file, kind, name, mimeType);
  }

  async function loadMedia() {
    const state = await fetchState();
    return state.media;
  }

  async function clearMediaFile() {
    if (backendMode === "vercel-blob" || backendMode === "sqlite") {
      try {
        await fetch("/api/media", { method: "DELETE" });
      } catch {
        // Ignore network error while clearing local preview
      }
    }
    await clearIndexedDBMedia();
    pingMediaStorage("media-cleared");
  }

  function ensureLiveTransport(onUpdate) {
    if (syncStarted) return;
    syncStarted = true;

    if (backendMode === "sqlite" && typeof EventSource !== "undefined") {
      try {
        eventSource = new EventSource("/api/events");
        eventSource.onmessage = (event) => {
          try {
            const payload = JSON.parse(event.data);
            if (payload && payload.type) {
              onUpdate(payload);
            }
          } catch {
            // Ignore keepalive frames
          }
        };
      } catch {
        eventSource = null;
      }
    } else if (backendMode === "vercel-blob") {
      pollTimer = setInterval(async () => {
        if (document.visibilityState === "hidden") return;
        const prevSig = lastSnapshotSig;
        const prevMediaUrl = (() => {
          try {
            return JSON.parse(prevSig || "{}").media?.url || null;
          } catch {
            return null;
          }
        })();
        const snapshot = await fetchState();
        if (lastSnapshotSig !== prevSig) {
          const nextMediaUrl = snapshot.media ? snapshot.media.url : null;
          if (nextMediaUrl !== prevMediaUrl) {
            onUpdate({ type: nextMediaUrl ? "media-updated" : "media-cleared" });
          } else {
            onUpdate({ type: "settings", settings: snapshot.settings });
          }
        }
      }, 2500);
    }
  }

  function subscribe(onUpdate) {
    const onMessage = (event) => {
      if (event && event.data && event.data.type) {
        onUpdate(event.data);
      }
    };
    const onStorage = (event) => {
      if (!event) return;
      if (event.key === SETTINGS_KEY) {
        onUpdate({ type: "settings", settings: loadSettings() });
      } else if (event.key === MEDIA_PING_KEY && event.newValue) {
        try {
          const payload = JSON.parse(event.newValue);
          if (payload && payload.type) {
            onUpdate({ type: payload.type });
          }
        } catch {
          onUpdate({ type: "media-updated" });
        }
      }
    };

    if (channel) {
      channel.addEventListener("message", onMessage);
    }
    window.addEventListener("storage", onStorage);

    // Detect backend once so SSE (local SQLite) or polling (Vercel Blob) starts accurately
    setTimeout(() => {
      if (backendMode === "unknown") {
        fetchState().then(() => ensureLiveTransport(onUpdate));
      } else {
        ensureLiveTransport(onUpdate);
      }
    }, 300);

    return () => {
      if (channel) {
        channel.removeEventListener("message", onMessage);
      }
      window.removeEventListener("storage", onStorage);
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      syncStarted = false;
    };
  }

  window.MockupStore = {
    DEFAULT_BAR_STATE,
    DEFAULT_MEDIA_SETTINGS,
    loadSettings,
    fetchState,
    saveSettings,
    saveSettingsAsync,
    saveMediaFile,
    loadMedia,
    loadMediaFile: loadMedia,
    clearMediaFile,
    subscribe
  };
})();
