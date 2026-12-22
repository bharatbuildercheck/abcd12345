# Mobile Screen — Status Bar Mockup

Interactive HTML mobile phone mockup (`375 × 780`) featuring a recreated Android / One UI status bar, full-page `/video` display, Home page Video Controller, and persistent cross-device storage (Vercel Blob on Vercel, SQLite locally).

## Features

- **Home Controller (`/`)**:
  - Recreated status bar (`11:26`, Google `G`, `•••`, center camera cutout, roaming `R`, 4 signal bars, Wi-Fi arrows, red-gray `17` battery pill).
  - Live controls for clock time, **Top Bar Font Size** (`10px`–`20px`), battery level, signal bars, icon toggles, charging state, and camera cutout.
  - Screen presets: **Today**, **Messages**, **Media**, and **Blank**.
  - **Media Upload & Video Controller**: Upload or drag-and-drop images and videos. Video controls (**Cover / Contain / Scroll**, **White / Black** backdrop, **Show Top Bar on `/video`**, **Open `/video`**, **New Tab**, **Play / Pause**, **Restart**, **Mute / Sound**, **Loop**, and **Speed** `0.5×`–`2×`) live on `/` and sync live to `/video`.
- **Video Screen (`/video`)**:
  - Uploading a video automatically navigates to `/video`, which turns the window into the mobile screen directly: the **recreated top status bar** at the top + the **uploaded video filling the rest of the screen with nothing else** (`autoplay`, `muted`, `loop`, `playsinline`, zero native play/timer controls).
  - The top bar on `/video` is **on by default** and can be toggled from the Home page (`Show Top Bar on /video`). Press `Esc` to return to `/`.

## Vercel Deployment (Cross-Device Desktop + Mobile Sync)

This project includes Vercel Blob API routes (`/api/state`, `/api/upload`, `/api/media`) so uploaded clips appear across desktop and mobile browsers on Vercel.

1. Open your project in the Vercel Dashboard (`abcd12345`).
2. Go to **Storage** → **Create Database** → **Blob**, then **Connect to Project**.
3. Trigger a **Redeploy** so `BLOB_READ_WRITE_TOKEN` is active.

The header badge on `/` switches to **Cloud Synced** once Vercel Blob is connected.

## Local Development (SQLite Persistence)

Run the zero-dependency Python 3 server:

```sh
python3 server.py
```

Then visit `http://127.0.0.1:8765/`. Uploaded media and settings are stored in `data/mockup.db` and `data/media_active` (gitignored) and synced live via SSE.
