// Static New Tab — keeps one New Tab page pinned in every normal window.
//
// Rules:
//  1. Every normal window has exactly one "managed" tab: a pinned New Tab page.
//  2. When the managed tab navigates somewhere real (typed URL, search,
//     shortcut click), it is unpinned, moved to the end of the tab strip
//     (where Ctrl+T / "+" would have put it) and a fresh pinned New Tab
//     is created in the background.
//  3. When a fresh, unpinned New Tab appears ("+", Ctrl+T), it is closed at
//     once and the pinned one is shown instead. Closing it before it has
//     loaded keeps it out of "Recently closed", so Ctrl+Shift+T still
//     reopens your last real tab. In a window without a pinned New Tab yet
//     (e.g. a new window), it is replaced by a pinned one.

importScripts('settings.js'); // Settings: defaults on a fresh install
importScripts('add-page.js'); // AddPage: right-click menus, toolbar button, Alt+Shift+S

const STORAGE_KEY = 'managed';

// URLs that are a New Tab page wherever they show up.
const NTP_RE = /^(chrome|edge|brave|vivaldi):\/\/(newtab|new-tab-page)\b|^chrome-search:\/\/local-ntp/;
// Browser-internal URLs a New Tab page can land on while it first loads
// (e.g. another extension's New Tab override).
const INTERNAL_RE = /^(chrome|chrome-extension|chrome-search|chrome-untrusted|about|edge|brave|vivaldi):/;

// The pinned tab shows this extension page directly (not chrome://newtab):
// a chrome://newtab page can never take keyboard focus from the browser's
// address bar, an extension page can, so its own address bar gets the cursor.
const OWN_URL = chrome.runtime.getURL('newtab.html');
const isOwnPage = (url) => !!url && url.startsWith(OWN_URL);
const isNtpUrl = (url) => !!url && (NTP_RE.test(url) || isOwnPage(url));
const tabUrl = (tab) => tab.pendingUrl || tab.url || '';

// windowId -> { tabId, settled, home: [urls] }
//   settled: the tab finished its first load; before that, internal URLs
//            the tab passes through are recorded as "home" instead of
//            being treated as navigation.
let managed = null;

// Ids of New Tabs left open until you switch away from them (see onNewTab).
const LEFT_OPEN_KEY = 'leftOpen';
let leftOpen = [];

async function load() {
  if (managed) return;
  const data = await chrome.storage.session.get([STORAGE_KEY, LEFT_OPEN_KEY]);
  managed = data[STORAGE_KEY] || {};
  leftOpen = data[LEFT_OPEN_KEY] || [];
}

function save() {
  return chrome.storage.session.set({ [STORAGE_KEY]: managed, [LEFT_OPEN_KEY]: leftOpen });
}

// Run handlers one at a time so that bursts of tab events
// (new window, session restore) cannot interleave.
let chain = Promise.resolve();
function run(label, fn) {
  chain = chain
    .then(load)
    .then(fn)
    .catch((err) => console.warn(`[static-new-tab] ${label}:`, err));
  return chain;
}

// Windows that can't hold our pinned tab. Helium reports a
// Picture-in-Picture window (Google Meet's mini player when you leave its
// tab, video players…) as a "normal" window; asked to put a tab in it, the
// browser puts the tab in another window instead, which used to pile up
// extra pinned tabs there.
const tabless = new Set();

// A Picture-in-Picture window's only tab has no address, or about:blank
// (recent versions) with the tab that opened it as opener; a real new window
// starts with the New Tab page.
const looksLikePictureInPicture = (win) => {
  const tab = win.tabs?.length === 1 && win.tabs[0];
  if (!tab || tab.pendingUrl) return false;
  return !tab.url || (tab.url === 'about:blank' && tab.openerTabId != null);
};

// Helium shares pinned tabs between windows: pinning a tab adds it to the
// profile's list of pinned tabs, which every window shows; a copy closed
// while still on that list is opened again. Unpinning a tab takes it off the
// list, in every window.
//
// Close pinned New Tabs that duplicate the managed one, unless they keep
// coming back: a tab the browser reopens as soon as it is closed made pinned
// tabs appear and disappear endlessly. An extra pinned tab is better.
const recentCloses = new Map(); // windowId -> times pinned tabs were closed
async function closeDuplicateTabs(windowId, ids) {
  if (!ids.length) return;
  const now = Date.now();
  const times = (recentCloses.get(windowId) || []).filter((t) => now - t < 10000);
  recentCloses.set(windowId, times);
  if (times.length >= 5) return;
  times.push(now);
  await chrome.tabs.remove(ids).catch(() => {});
}

async function isNormalWindow(windowId) {
  if (tabless.has(windowId)) return false;
  try {
    const win = await chrome.windows.get(windowId, { populate: true });
    if (win.type !== 'normal') return false;
    if (looksLikePictureInPicture(win)) {
      tabless.add(windowId);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// Close pinned New Tabs other than the managed one (duplicates).
async function closeDuplicates(windowId, keepId) {
  const pinned = await chrome.tabs.query({ windowId, pinned: true });
  await closeDuplicateTabs(windowId, pinned.filter((t) => t.id !== keepId && isNtpUrl(tabUrl(t))).map((t) => t.id));
}

function entryFor(tab) {
  const m = managed[tab.windowId];
  return m && m.tabId === tab.id ? m : null;
}

function isManagedTabId(tabId) {
  return Object.values(managed).some((m) => m.tabId === tabId);
}

function manage(tab) {
  managed[tab.windowId] = {
    tabId: tab.id,
    settled: tab.status === 'complete',
    home: [tabUrl(tab)].filter(Boolean),
  };
}

// Manage a pinned tab, switching an old-style chrome://newtab one to our page.
async function adopt(tab) {
  manage(tab);
  if (!isOwnPage(tabUrl(tab))) await chrome.tabs.update(tab.id, { url: OWN_URL }).catch(() => {});
  else await wake(tab);
}

function isHome(m, url) {
  return isNtpUrl(url) || m.home.includes(url) || (!m.settled && INTERNAL_RE.test(url));
}

// The pinned New Tabs of a window. With pinned tabs shared between windows,
// the browser adds the other windows' pinned New Tab to a window a moment
// after a new window opens, or after one is pinned elsewhere: wait for it
// rather than pinning a second one, which the browser would then copy into
// every window.
async function pinnedNtps(windowId) {
  const query = async () =>
    (await chrome.tabs.query({ windowId, pinned: true })).filter((t) => isNtpUrl(tabUrl(t)));
  const ntps = await query();
  if (ntps.length || !Object.keys(managed).some((w) => +w !== windowId)) return ntps;
  await new Promise((resolve) => setTimeout(resolve, 250));
  return query();
}

// Where and when the last managed tab was unpinned: unpinning a tab unpins
// its copies in the other windows too (shared pinned tabs).
let lastUnpin = null;
const unpinnedElsewhere = (windowId) =>
  !!lastUnpin && lastUnpin.windowId !== windowId && Date.now() - lastUnpin.time < 1000;

// Helium's persistent pins: closing a pinned tab doesn't remove it, it
// hibernates it (the page is discarded, the tab stays with a grayed-out
// icon), and a window left with only hibernated pins closes. Load the page
// again in the background, as when the pinned tab is closed while shown, so
// the window keeps a live tab.
async function wake(tab) {
  if (tab?.discarded) await chrome.tabs.reload(tab.id).catch(() => {});
}

// Make sure the window has a live managed tab; adopt a pinned New Tab if
// one is already there, otherwise create one in the background.
async function ensure(windowId) {
  const m = managed[windowId];
  const current = m && (await chrome.tabs.get(m.tabId).catch(() => null));
  if (current) {
    await wake(current);
    await closeDuplicates(windowId, m.tabId);
    return;
  }
  delete managed[windowId];
  if (!(await isNormalWindow(windowId))) {
    await save();
    return;
  }

  const ntps = await pinnedNtps(windowId);
  if (ntps.length) {
    await adopt(ntps[0]);
    // Extra pinned New Tabs are duplicates (e.g. after a crash restore).
    await closeDuplicateTabs(windowId, ntps.slice(1).map((t) => t.id));
  } else {
    const tab = await chrome.tabs.create({ windowId, url: OWN_URL, pinned: true, active: false });
    if (tab.windowId !== windowId) {
      // The browser put it elsewhere: this window can't hold tabs. Unpin
      // the tab before closing it, or the browser opens it again.
      tabless.add(windowId);
      await chrome.tabs.update(tab.id, { pinned: false }).catch(() => {});
      await chrome.tabs.remove(tab.id).catch(() => {});
      await save();
      return;
    }
    manage(tab);
  }
  await save();
}

async function reconcile() {
  managed = {};
  const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
  for (const win of windows) await ensure(win.id);
  await save();
}

// How long a New Tab can be shown before you may have started typing in it.
const TYPING_DELAY = 300;

// A New Tab page appeared in a window (`created`: a new tab).
async function onNewTab(tab, { created = false } = {}) {
  if (isManagedTabId(tab.id) || !isNtpUrl(tabUrl(tab))) return;
  if (!(await isNormalWindow(tab.windowId))) return;

  const old = managed[tab.windowId];
  const oldTab = old && (await chrome.tabs.get(old.tabId).catch(() => null));

  if (tab.pinned) {
    // A restored pinned New Tab: adopt it, or drop it if we already have one.
    if (oldTab) await closeDuplicateTabs(tab.windowId, [tab.id]);
    else {
      await adopt(tab);
      await save();
    }
    return;
  }

  // A New Tab that has been on screen long enough to type in: the one the
  // browser opens at startup, before this service worker is running, or one
  // opened while it takes its time to wake up. Replacing it would throw away
  // what you started typing in it (in the browser's address bar, or in the
  // page). Leave it, with a pinned New Tab in the background, and close it
  // once you switch away from it (see closeLeftOpen).
  const now = created && (await chrome.tabs.get(tab.id).catch(() => null));
  if (now && now.active && now.lastAccessed && Date.now() - now.lastAccessed > TYPING_DELAY) {
    if (!leftOpen.includes(tab.id)) leftOpen.push(tab.id);
    if (oldTab) await save();
    else await ensure(tab.windowId);
    return;
  }

  // "+" / Ctrl+T: show the pinned New Tab instead.
  if (oldTab) {
    await chrome.tabs.remove(tab.id).catch(() => {});
    await chrome.tabs.update(oldTab.id, { active: true });
    return;
  }

  // First New Tab of a window: show the pinned New Tab the browser brings
  // from the other windows (see pinnedNtps)…
  const [shared] = await pinnedNtps(tab.windowId);
  if (shared) {
    await adopt(shared);
    await save();
    await chrome.tabs.update(shared.id, { active: true }).catch(() => {});
    await chrome.tabs.remove(tab.id).catch(() => {});
    return;
  }

  // …or replace it with a pinned page of our own (created first, so the
  // window never runs out of tabs).
  const pinned = await chrome.tabs.create({ windowId: tab.windowId, url: OWN_URL, pinned: true, active: true });
  manage(pinned);
  await save();
  await chrome.tabs.remove(tab.id).catch(() => {});
}

// Close the New Tabs left open (onNewTab) that you switched away from while
// they still showed the New Tab page; forget those gone or used for a page.
async function closeLeftOpen() {
  if (!leftOpen.length) return;
  const keep = [];
  for (const id of leftOpen) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (!tab || tab.pinned || !isNtpUrl(tabUrl(tab))) continue;
    if (tab.active) keep.push(id);
    else await chrome.tabs.remove(id).catch(() => {});
  }
  leftOpen = keep;
  await save();
}

// A regular tab went to the New Tab page: the "Back" button of an error page
// shown in a tab with nothing to go back to (e.g. "This site doesn't support
// a secure connection") loads the New Tab page in it, and going back from a
// page opened in the pinned tab returns to it. Show the pinned New Tab
// instead, as for "+".
async function onNavigatedToNewTab(tabId) {
  if (leftOpen.includes(tabId)) return; // the New Tab it was opened with
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab && !tab.pinned) await onNewTab(tab);
}

// Surfshark (5.6) wakes its proxy up after a failed connection, when no
// open page can do it, by loading https://ext.surfshark.com/…?shark_bite=…
// in a pinned background tab that it closes once loaded. Helium opens a
// closed pinned tab again (shared and persistent pins), so that tab stayed.
// Unpin it, so that closing it closes it, and close what's left of it (its
// copies in other windows, or the tab itself when it came back already).
const SHARK_BITE_RE = /^https:\/\/ext\.surfshark\.com\/[^#]*[?&]shark_bite=/;
async function unpinSharkBite(tab) {
  if (!tab.pinned || !SHARK_BITE_RE.test(tabUrl(tab))) return;
  await chrome.tabs.update(tab.id, { pinned: false }).catch(() => {});
  setTimeout(() => chrome.tabs.remove(tab.id).catch(() => {}), 5000);
}

// The managed tab left the New Tab page: release it as a regular tab.
async function release(tab) {
  delete managed[tab.windowId];
  await save();
  lastUnpin = { windowId: tab.windowId, time: Date.now() };
  await chrome.tabs.update(tab.id, { pinned: false });
  await chrome.tabs.move(tab.id, { index: -1 });
  await ensure(tab.windowId);
}

// ---------------------------------------------------------------------------
// Event wiring (must be registered synchronously at top level for MV3).

chrome.runtime.onInstalled.addListener(() => {
  run('defaults', () => Settings.applyDefaultsIfFresh());
  run('installed', reconcile);
});
chrome.runtime.onStartup.addListener(() => {
  run('defaults', () => Settings.applyDefaultsIfFresh());
  run('startup', reconcile);
});

chrome.tabs.onCreated.addListener((tab) => {
  // Not queued: it must be unpinned before Surfshark closes it.
  unpinSharkBite(tab);
  // A tab the pinned page opened itself (e.g. search by image, a form posted
  // to a new tab): the browser puts it next to its opener; move it to the
  // end, where everything opened from the pinned tab goes.
  if (tab.openerTabId != null && !tab.pinned) {
    run('opened by pinned tab', async () => {
      if (isManagedTabId(tab.openerTabId)) await chrome.tabs.move(tab.id, { index: -1 }).catch(() => {});
    });
  }
  run('tab created', () => onNewTab(tab, { created: true }));
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url || change.pinned) unpinSharkBite(tab);
  return run('tab updated', async () => {
    const m = entryFor(tab);
    if (!m) {
      if (change.url && !tab.pinned && isNtpUrl(change.url)) await onNavigatedToNewTab(tabId);
      return;
    }

    if (change.pinned === false) {
      delete managed[tab.windowId];
      if (unpinnedElsewhere(tab.windowId) && isHome(m, tab.url)) {
        // A copy of the pinned tab unpinned (or released) in another window:
        // the window gets the new pinned tab, the copy goes.
        await ensure(tab.windowId);
        const replacement = managed[tab.windowId];
        const { active } = await chrome.tabs.get(tab.id).catch(() => ({}));
        if (active && replacement) await chrome.tabs.update(replacement.tabId, { active: true }).catch(() => {});
        if (replacement) await chrome.tabs.remove(tab.id).catch(() => {});
        return;
      }
      // Unpinned by hand: let it go and pin a new one.
      lastUnpin = { windowId: tab.windowId, time: Date.now() };
      await ensure(tab.windowId);
      return;
    }

    if (change.discarded) return wake(tab);

    if (change.url) {
      if (!isHome(m, change.url)) return release(tab);
      if (!m.home.includes(change.url)) m.home.push(change.url);
    }
    if (change.status === 'complete' && !m.settled) {
      m.settled = true;
      if (isHome(m, tab.url) && !m.home.includes(tab.url)) m.home.push(tab.url);
    }
    await save();
  });
});

chrome.tabs.onRemoved.addListener((tabId, { windowId, isWindowClosing }) =>
  run('tab removed', async () => {
    if (managed[windowId]?.tabId !== tabId) return;
    delete managed[windowId];
    if (isWindowClosing) await save();
    else await ensure(windowId); // closed by hand: bring it back
  })
);

chrome.tabs.onActivated.addListener(() => run('tab activated', closeLeftOpen));

// Discarding a tab (Helium hibernating a closed pin) gives it a new id.
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) =>
  run('tab replaced', async () => {
    const m = Object.values(managed).find((e) => e.tabId === removedTabId);
    if (!m) return;
    m.tabId = addedTabId;
    await save();
    await wake(await chrome.tabs.get(addedTabId).catch(() => null));
  })
);

chrome.tabs.onDetached.addListener((tabId, { oldWindowId }) =>
  run('tab detached', async () => {
    if (managed[oldWindowId]?.tabId !== tabId) return;
    delete managed[oldWindowId];
    await ensure(oldWindowId);
  })
);

chrome.tabs.onAttached.addListener((tabId) =>
  run('tab attached', async () => {
    const tab = await chrome.tabs.get(tabId);
    await onNewTab(tab);
  })
);

// Give a new window a moment to receive its first tab, so a Ctrl+N
// New Tab is adopted instead of us creating one and then swapping.
chrome.windows.onCreated.addListener(
  (win) => setTimeout(() => run('window created', () => ensure(win.id)), 300),
  { windowTypes: ['normal'] }
);

chrome.windows.onRemoved.addListener((windowId) =>
  run('window removed', async () => {
    tabless.delete(windowId);
    recentCloses.delete(windowId);
    if (!managed[windowId]) return;
    delete managed[windowId];
    await save();
  })
);
