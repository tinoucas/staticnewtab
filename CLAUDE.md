# Working on this repo

- Commit and push directly to `main`. No feature branches or pull requests
  needed.
- Bump `"version"` in `manifest.json` in the same commit as any change you
  can see or use in the extension: the minor number for a new feature
  (1.8.0 → 1.9.0), the patch number for a fix or tweak (1.8.0 → 1.8.1).
  Changes only to docs or `tools/` scripts don't need a bump (a rebuilt
  `data/site-search.json` does).
- This is an unpacked Chromium MV3 extension (Helium is the target browser).
  There is no build step; these files are loaded as-is:
  - `manifest.json`
  - `background.js`: pinned-tab logic
  - `newtab.html` / `newtab.css` / `newtab.js`: the New Tab page and shortcuts
  - `bookmarks.js`: bookmarks bar and its dropdown menu system
  - `bookmarks-edit.js`: right-click menu for bookmarks
  - `omnibox.js`: the in-page address bar (inline domain completion,
    suggestions)
  - `site-search.js`: how to search a site for "Tab to search" in the
    address bar: `data/site-search.json` (built from Kagi's MIT bangs list by
    `tools/build-site-search.py`), else the site's OpenSearch description
    (needs the optional all-sites access), else `site:` with the chosen engine
  - `history.js`: History button (recently closed) next to the address bar (reuses the
    bookmarks bar's menu system)
  - `favicons.js`: icons for tiles, bookmarks and suggestions: the
    browser's favicon cache first, else the site's /favicon.ico or
    /apple-touch-icon.png (use `Favicons.set(img, url)`); with the optional
    all-sites permission (Edit → Missing icons…), the icon the site's page
    declares, saved in chrome.storage.local "siteIcons"
  - `clock.js`: optional clock (hours:minutes, date under it) above the
    address bar, 12- or 24-hour (Edit → Clock…), stored in chrome.storage.local "clock"
  - `wallpaper.js`: background image, stored in IndexedDB (drop an image on the
    wallpaper dialog; dropped on the page, an image starts a search by image)
  - `image-drop.js` / `image-search.js`: search by image. Google Lens, or
    Bing visual search when Bing is the chosen engine; the page posts the
    image in a form with target _blank (allowed without a click on extension
    pages), and background.js moves tabs opened by the pinned tab to the end
  - `icon.svg`: favicon of the pinned tab; `icons/*.png` (rendered from it):
    extension and toolbar icons
  - `add-page.js`: "Add this page / link to Static New Tab" (right-click
    menus, toolbar button, Alt+Shift+S); loaded by background.js
  - `settings.js`: export/import of all settings, and defaults from
    `defaults/settings.json` on a fresh install (also loaded by background.js
    via importScripts)
- `defaults/settings.json` holds the user's personal settings: it is
  git-ignored and the repo is public, so never commit it.
- Helium shares pinned tabs between windows (profile pref `pinned_tabs`):
  pinning a tab copies it into every window, unpinning one copy unpins them
  all, and closing a copy that is still pinned makes the browser open it
  again. So background.js waits a moment for the browser's copy before
  pinning a New Tab in a window (new window, after an unpin elsewhere);
  when the pinned tab is unpinned or released in one window, the copies
  unpinned with it in the other windows are closed; and closing duplicate
  pinned New Tabs stops if they keep coming back.
- Helium's persistent pins: closing a pinned tab hibernates it (the page
  is discarded, the tab stays with a grayed-out icon; the discard gives it a
  new id, `chrome.tabs.onReplaced`), and a window left with only hibernated
  pins closes. background.js reloads the pinned New Tab in the background
  when that happens. Simulate it in tests with `chrome.tabs.discard`.
- Helium reports Picture-in-Picture windows (Google Meet's mini player…) as
  type "normal": background.js recognises them (one tab with no URL, or
  about:blank with an opener) and never gives them a pinned tab; a tab the
  browser puts in another window than asked is unpinned, then closed.
- Surfshark's extension opens a pinned background tab
  (`ext.surfshark.com/…?shark_bite=…`) after a failed connection, then closes
  it; Helium brings closed pinned tabs back, so background.js unpins it at
  once and closes any leftover copy.
- At startup Helium opens its own New Tab (`chrome://newtab`, showing this
  page through the override) as the active tab, besides the restored pinned
  one (hibernated). background.js closes it and shows the pinned tab, which
  loads it. Leaving it open so that what you started typing in it isn't lost
  was tried (1.9.2) and dropped: the extra tab is unwanted, and closing it
  closed the window (only a hibernated pin left), so it quit the browser.
  To test startup, the extension must be installed as unpacked in the
  profile (`extensions.settings` in `Default/Preferences`, location 4):
  extensions from `--load-extension` miss the startup tab events. Headless
  Helium doesn't open the startup New Tab. Chromium keeps running a cached
  service worker after background.js changes in a profile; use a fresh one.
- Reproduce Picture-in-Picture in tests with
  `documentPictureInPicture.requestWindow()` after a click, in Helium itself
  (`/opt/helium-browser-bin/helium`, headless works).
- The pinned tab is `chrome-extension://<id>/newtab.html` (opened directly,
  not through `chrome://newtab`) so the page can take the keyboard focus.
- Open pages from the page with `openUrl()` (newtab.js, chrome.tabs.create),
  never by navigating the pinned tab (links, chrome.tabs.update,
  location.href): those are sent as cross-site requests without SameSite=Strict
  cookies. Searches open the chosen engine's URL with `openUrl()` too;
  chrome.search.query (option "Browser default") takes seconds in Helium.
- Test with Playwright: `playwright-core` (no bundled browser) isn't installed
  permanently; install it in a temporary directory outside the repo
  (`npm install --prefix <dir> playwright-core`) and load it from the script
  with `createRequire('<dir>/')('playwright-core')`. Launch Helium itself
  (`executablePath: '/opt/helium-browser-bin/helium'`, headless works) with
  `chromium.launchPersistentContext` and a fresh profile directory, loading the
  extension with `--disable-extensions-except` / `--load-extension`. Get the
  extension's id from the service worker's URL, open
  `chrome-extension://<id>/newtab.html`, and drive tabs and settings through
  the service worker (`chrome.tabs.*`, `chrome.storage.local`). Keep test
  scripts out of the repo.
