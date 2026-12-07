# Google Tasks Sidebar (Themed + Scrollable Tabs)

A lightweight Firefox / Floorp sidebar extension for Google Tasks that follows your system dark/light theme and replaces the task-list drawer/dropdown with a scrollable, reorderable top tab bar.

**[Install from Firefox Add-ons (AMO)](https://addons.mozilla.org/en-US/firefox/addon/google-tasks-sidebar-tabs/)**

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

## Installation

### Recommended: Firefox Add-ons Store
1. Install directly from **[Firefox Add-ons (AMO)](https://addons.mozilla.org/en-US/firefox/addon/google-tasks-sidebar-tabs/)** in Firefox or Floorp.
2. Open Google Tasks using either:
   - **Floorp Web Panel (Recommended — single clean header + native Container support):** Click **`+`** in Floorp's sidebar → **Web Panel** → `https://tasks.google.com/tasks/`. The extension automatically enhances it with the dark/light theme and scrollable tab bar.
   - **Extension Sidebar:** Click the **Google Tasks** toolbar button (or select **Google Tasks** in the Firefox/Floorp sidebar).

### Development / Local Install
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `manifest.json`.
3. To build an `.xpi` package locally, run:
   ```bash
   ./package.sh
   ```
   The packaged archive is written to `dist/google-tasks-sidebar-<version>.xpi`.
