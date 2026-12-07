# Google Tasks Sidebar (Themed + Scrollable Tabs)

A lightweight Firefox / Floorp sidebar extension for Google Tasks that follows your system dark/light theme and replaces the task-list drawer/dropdown with a scrollable, reorderable top tab bar.

| Dark Mode | Light Mode |
| :---: | :---: |
| ![Dark Mode](screenshots/dark.png) | ![Light Mode](screenshots/light.png) |

## Features

- Uses your existing Google session directly (`tasks.google.com/tasks/` and `tasks.google.com/embed/`) with zero OAuth/API setup.
- Automatically follows your system/browser **Light & Dark theme** (`prefers-color-scheme`) — using Google's native dark theme when available and applying a smart Material Dark fallback otherwise.
- Replaces Google Tasks' left drawer / dropdown with a **horizontally scrollable top tab bar**:
  - Instant single-list switching with zero horizontal board scrolling or stutter
  - Live task-count badges that update automatically as you add or complete tasks
  - Remembers your last active task list and custom tab order per Google account across reloads
  - Drag-and-drop tabs in the top bar to reorder your task lists
  - Mouse-wheel horizontal scrolling, overflow fade hints, and keyboard arrow-key navigation
  - Quick **`+`** New List, **`↻`** Refresh, and **Google Account Switcher** buttons (switch between `/u/0`, `/u/1`, etc. or open Google's Account Chooser in-place)
- Automatically stays out of the way in wide desktop tabs (`> 1000px`) and in Gmail/Calendar iframes (`all_frames: false`).

## Project Structure

- `manifest.json` — Firefox/Floorp WebExtension manifest (Manifest V2, `sidebar_action` + `browser_action`).
- `background.js` — Toggles the sidebar when clicking the toolbar icon.
- `sidebar/sidebar.html` & `sidebar/sidebar.js` — Theme-aware loader that opens Google Tasks directly in the sidebar.
- `content/theme.css` — System dark/light theme support, zero-flash drawer hiding, and single-list full-width card layout.
- `content/topbar.js` — Discovers task lists, renders the Shadow DOM scrollable top bar, and handles instant list switching & live count syncing.
- `icons/icon.svg` — Extension icon.

## How to Load in Floorp / Firefox

### Option 1: Temporary Add-on (Fastest for testing)
1. Open `about:debugging#/runtime/this-firefox` in Floorp.
2. Click **Load Temporary Add-on…** and select `manifest.json`.
3. Use either:
   - **Floorp Web Panel (Recommended — single clean header):** Click **`+`** in Floorp's sidebar → **Web Panel** → `https://tasks.google.com/tasks/`
   - **Extension Sidebar:** Click the **Google Tasks** toolbar button.

### Option 2: Permanent Local Install in Floorp
1. Package the extension into an `.xpi` from inside `/home/asher/google_tasks_extension/`:
   ```bash
   zip -r ../google-tasks-sidebar.xpi manifest.json background.js icons sidebar content
   ```
2. In Floorp, open `about:config` and set `xpinstall.signatures.required` to `false`.
3. Open `about:addons`, click the gear icon, choose **Install Add-on From File…**, and select `google-tasks-sidebar.xpi`.
