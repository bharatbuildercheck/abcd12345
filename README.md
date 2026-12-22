# Mobile Screen — Status Bar Mockup

Interactive HTML mobile phone mockup (`375 × 780`) featuring a recreated Android / One UI status bar, screen presets, image/video upload, and live customization controls.

## Features

- **Recreated Status Bar** (default state): `11:26`, Google `G`, `•••` notification overflow dots, center punch-hole camera, roaming `R` badge, 4 signal bars, Wi-Fi with up/down activity arrows, and red-gray `17` battery pill.
- **Notification Shade**: Tap the status bar inside the phone to pull down the notification shade with quick toggles.
- **Screen Presets**: Switch between **Today**, **Messages**, **Media**, and **Blank**.
- **Media Upload**: Upload or drag-and-drop images (`PNG`, `JPG`, `GIF`, `WebP`, etc.) and videos (`MP4`, `WebM`, etc.) onto the dropzone or phone screen.
  - Videos automatically fit edge-to-edge (**Cover** mode), autoplay silently in a loop, and hide native play/timer controls.
  - Switch between **Cover / Contain / Scroll** fit modes and **White / Black** backdrops.
- **Live Controls**: Adjust the clock time, **Top Bar Font Size** (`10px`–`20px`, scaling time, icons, battery pill, and bar height proportionally), battery level, signal bars, icon toggles, charging state, and camera cutout, with a **Reset to Original Bar** button.

## Local Preview

Open `index.html` directly in a browser, or serve it locally:

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

Then visit `http://127.0.0.1:8765/`.
