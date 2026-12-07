(() => {
  "use strict";

  // Only run when loaded as a top-level document (inside Floorp/Firefox sidebar or Web Panel),
  // not when embedded in an iframe inside Gmail or Google Calendar.
  if (window.self !== window.top) {
    return;
  }

  const HOST_ID = "gtasks-topbar-host";
  const HIDDEN_DROPDOWN_ATTR = "data-gtasks-ext-hidden-dropdown";
  const HIDDEN_HEADER_ATTR = "data-gtasks-ext-hidden-header";
  const HIDDEN_NAV_ATTR = "data-gtasks-ext-hidden-nav";
  const BOARD_ATTR = "data-gtasks-ext-board";
  const ACTIVE_CARD_ATTR = "data-gtasks-ext-active-card";
  const HIDDEN_CARD_ATTR = "data-gtasks-ext-hidden-card";
  const SIDEBAR_MAX_WIDTH = 1000;

  const isEmbedMode = () => window.location.pathname.startsWith("/embed");
  const isTasksWebAppMode = () => !isEmbedMode();
  const isSidebarWidth = () => window.innerWidth <= SIDEBAR_MAX_WIDTH;

  function getCurrentAccountIndex() {
    const pathMatch = window.location.pathname.match(/\/u\/(\d+)(\/|$)/);
    if (pathMatch) return parseInt(pathMatch[1], 10);
    const param = new URLSearchParams(window.location.search).get("authuser");
    if (param && /^\d+$/.test(param)) return parseInt(param, 10);
    return 0;
  }

  function getActiveListStorageKey() {
    return `gtasks_ext_active_list_u${getCurrentAccountIndex()}`;
  }

  function getTabOrderStorageKey() {
    return `gtasks_ext_tab_order_u${getCurrentAccountIndex()}`;
  }

  function loadSavedTabOrder() {
    try {
      const raw = window.localStorage.getItem(getTabOrderStorageKey());
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveTabOrder(orderedNames) {
    try {
      window.localStorage.setItem(getTabOrderStorageKey(), JSON.stringify(orderedNames));
    } catch (_) {
      // ignore
    }
  }

  function applySavedTabOrder(rawLists) {
    const saved = loadSavedTabOrder();
    if (!saved.length) return rawLists;
    const rank = new Map(saved.map((name, i) => [name, i]));
    return [...rawLists].sort((a, b) => {
      const ra = rank.has(a.name) ? rank.get(a.name) : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.name) ? rank.get(b.name) : Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return a.index - b.index;
    });
  }

  let shadowRoot = null;
  let tabsContainer = null;
  let scrollWrapper = null;
  let accountBtn = null;
  let accountMenu = null;
  let lists = []; // [{ name, count, isStarred, index, checkboxEl?, navEl? }]
  let activeListName = "";
  let isBusy = false;
  let syncScheduled = false;
  let triggerObserver = null;
  let observedTrigger = null;
  let navObserver = null;
  let observedNav = null;
  let navSyncTimer = null;
  let bodyMutationQueued = false;
  let lastWasSidebarWidth = isSidebarWidth();
  let cachedBoard = null;
  let cachedCards = []; // [{ el, title }]

  function saveActiveList(name) {
    if (!name) return;
    try {
      window.localStorage.setItem(getActiveListStorageKey(), name);
    } catch (_) {
      // ignore storage errors in restricted contexts
    }
  }

  function loadSavedActiveList() {
    try {
      return window.localStorage.getItem(getActiveListStorageKey()) || "";
    } catch (_) {
      return "";
    }
  }

  const ACCOUNTS_CACHE_KEY = "gtasks_ext_accounts_v1";
  let discoveredAccounts = null; // [{ index, name, email, avatarUrl }]
  let accountsDiscoveryPromise = null;

  function parseAccountFromDoc(doc, idx) {
    const accountEl = doc.querySelector(
      'a[aria-label*="Google Account"], button[aria-label*="Google Account"]'
    );
    let name = "";
    let email = "";
    let avatarUrl = "";

    if (accountEl) {
      const label = accountEl.getAttribute("aria-label") || "";
      const emailMatch = label.match(/\(([^)@\s]+@[^)\s]+)\)/);
      if (emailMatch) email = emailMatch[1];
      const nameMatch = label.match(/Google Account:\s*([^\n(]+)/i);
      if (nameMatch) name = nameMatch[1].trim();

      const img = accountEl.querySelector("img");
      if (img) {
        const src = img.getAttribute("src") || img.src || "";
        if (/^https?:\/\//i.test(src)) avatarUrl = src;
      }
    }

    return { index: idx, name, email, avatarUrl };
  }

  function getGoogleAccountInfo() {
    return parseAccountFromDoc(document, getCurrentAccountIndex());
  }

  function loadCachedAccounts() {
    try {
      const raw = window.sessionStorage.getItem(ACCOUNTS_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch (_) {
      // ignore
    }
    return null;
  }

  function saveCachedAccounts(accounts) {
    try {
      window.sessionStorage.setItem(ACCOUNTS_CACHE_KEY, JSON.stringify(accounts));
    } catch (_) {
      // ignore
    }
  }

  async function probeAccountAtIndex(idx) {
    try {
      const url = `https://tasks.google.com/u/${idx}/tasks/`;
      const res = await fetch(url, { credentials: "include", redirect: "follow" });
      if (!res.ok) return null;
      // If Google redirected to accounts.google.com (sign-in) or away from /u/{idx}/ (for idx > 0), slot is unused
      const finalUrl = res.url || "";
      if (/accounts\.google\.com/i.test(finalUrl)) return null;
      if (idx > 0 && !finalUrl.includes(`/u/${idx}/`)) return null;

      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, "text/html");
      const info = parseAccountFromDoc(doc, idx);

      // Fallback regex if OneBar avatar/email is embedded in script data
      if (!info.email) {
        const labelMatch = html.match(/Google Account:\s*([^"<\n(]+)\s*\(([^)@\s"]+@[a-zA-Z0-9.-]+)\)/i);
        if (labelMatch) {
          info.name = labelMatch[1].trim();
          info.email = labelMatch[2].trim();
        }
      }
      if (!info.avatarUrl) {
        const avatarMatch = html.match(/https:\/\/lh[0-9]+\.googleusercontent\.com\/ogw\/[^"'\s\\]+/);
        if (avatarMatch) {
          info.avatarUrl = avatarMatch[0].replace(/\\u003d/g, "=").replace(/\\\//g, "/");
        }
      }

      if (!info.email && !info.name) return null;
      return info;
    } catch (_) {
      return null;
    }
  }

  async function discoverSignedInAccounts(forceRefresh = false) {
    if (!forceRefresh && discoveredAccounts && discoveredAccounts.length > 0) {
      return discoveredAccounts;
    }
    if (!forceRefresh) {
      const cached = loadCachedAccounts();
      if (cached) {
        discoveredAccounts = cached;
        return discoveredAccounts;
      }
    }
    if (accountsDiscoveryPromise) return accountsDiscoveryPromise;

    accountsDiscoveryPromise = (async () => {
      const current = getGoogleAccountInfo();
      const found = [];
      const seenEmails = new Set();

      const MAX_SLOTS = 8;
      for (let idx = 0; idx < MAX_SLOTS; idx++) {
        let info;
        if (idx === current.index && (current.email || current.name)) {
          info = current;
        } else {
          info = await probeAccountAtIndex(idx);
        }

        if (!info) {
          // Stop once we hit the first unused slot past the current account
          if (idx > current.index) break;
          continue;
        }

        const key = (info.email || info.name).toLowerCase();
        if (seenEmails.has(key)) {
          // Google redirected an unused /u/N/ slot back to an already-seen account (e.g. u/0)
          break;
        }
        seenEmails.add(key);
        found.push(info);
      }

      if (found.length === 0 && (current.email || current.name)) {
        found.push(current);
      }

      discoveredAccounts = found;
      if (found.length > 0) {
        saveCachedAccounts(found);
      }
      accountsDiscoveryPromise = null;
      return discoveredAccounts;
    })();

    return accountsDiscoveryPromise;
  }

  function switchToAccountIndex(idx) {
    const targetUrl = isEmbedMode()
      ? `https://tasks.google.com/u/${idx}/embed/?origin=https://calendar.google.com&fullWidth=1`
      : `https://tasks.google.com/u/${idx}/tasks/`;
    window.location.href = targetUrl;
  }

  function openGoogleAccountChooser() {
    try {
      window.sessionStorage.removeItem(ACCOUNTS_CACHE_KEY);
    } catch (_) {}
    const continueUrl = encodeURIComponent(
      isEmbedMode()
        ? "https://tasks.google.com/embed/?origin=https://calendar.google.com&fullWidth=1"
        : "https://tasks.google.com/tasks/"
    );
    window.location.href = `https://accounts.google.com/AccountChooser?continue=${continueUrl}`;
  }

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isIconElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.getAttribute("aria-hidden") === "true") return true;
    const tag = el.tagName.toLowerCase();
    if (tag === "svg" || tag === "path" || tag === "style" || tag === "script" || tag === "input") {
      return true;
    }
    const cls = typeof el.className === "string" ? el.className : "";
    if (/material-icons|material-symbols|google-material-icons/i.test(cls)) {
      return true;
    }
    try {
      const font = window.getComputedStyle(el).fontFamily || "";
      if (/material\s*(icons|symbols)/i.test(font)) {
        return true;
      }
    } catch (_) {
      // ignore
    }
    return false;
  }

  function getCleanTextParts(root, ignoreVisibility = false) {
    if (!root) return [];
    const parts = [];
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent.trim();
        if (text) parts.push(text);
        return;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (isIconElement(node)) return;
        const style = window.getComputedStyle(node);
        if (style.display === "none") return;
        if (!ignoreVisibility && style.visibility === "hidden") return;
        for (const child of node.childNodes) {
          walk(child);
        }
      }
    };
    walk(root);
    return parts;
  }

  function getCleanText(root, ignoreVisibility = false) {
    return getCleanTextParts(root, ignoreVisibility).join(" ").replace(/\s+/g, " ").trim();
  }

  function parseNameAndCount(el) {
    const parts = getCleanTextParts(el);
    if (parts.length >= 2 && /^\d+\+?$/.test(parts[parts.length - 1])) {
      const count = parts.pop();
      return {
        name: parts.join(" ").replace(/\s+/g, " ").trim(),
        count
      };
    }
    const fallback = (parts.join(" ") || el.getAttribute("aria-label") || "")
      .replace(/\s+/g, " ")
      .trim();
    return { name: fallback, count: "" };
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      parseFloat(style.opacity) === 0
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function dispatchClick(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const baseOpts = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      button: 0,
      clientX: cx,
      clientY: cy
    };
    el.dispatchEvent(new PointerEvent("pointerdown", { ...baseOpts, buttons: 1, pointerType: "mouse", isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mousedown", { ...baseOpts, buttons: 1, detail: 1 }));
    el.dispatchEvent(new PointerEvent("pointerup", { ...baseOpts, buttons: 0, pointerType: "mouse", isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mouseup", { ...baseOpts, buttons: 0, detail: 1 }));
    el.dispatchEvent(new MouseEvent("click", { ...baseOpts, buttons: 0, detail: 1 }));
  }

  // ---------------------------------------------------------------------------
  // Automatic System Dark/Light Theme Filter
  // ---------------------------------------------------------------------------

  function getElementLuminance(el) {
    if (!el) return null;
    const bg = window.getComputedStyle(el).backgroundColor;
    const match = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (!match) return null;
    const alpha = match[4] !== undefined ? parseFloat(match[4]) : 1;
    if (alpha < 0.5) return null;
    const r = parseInt(match[1], 10);
    const g = parseInt(match[2], 10);
    const b = parseInt(match[3], 10);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }

  function updateThemeFilter() {
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    if (!prefersDark) {
      document.documentElement.classList.remove("gtasks-ext-needs-dark-filter");
      return;
    }

    // Measure Google's true background color without our filter
    const hadFilter = document.documentElement.classList.contains("gtasks-ext-needs-dark-filter");
    if (hadFilter) {
      document.documentElement.classList.remove("gtasks-ext-needs-dark-filter");
    }

    const candidates = [
      document.querySelector("main, [role='main']"),
      findAppRoot(),
      document.body
    ];

    let lum = null;
    for (const el of candidates) {
      lum = getElementLuminance(el);
      if (lum !== null) break;
    }

    // If Google rendered a light background (or hasn't painted yet on /embed/), apply dark filter.
    // If Google already rendered native dark mode (lum < 0.45), leave it native!
    if ((lum !== null && lum > 0.45) || (lum === null && isEmbedMode())) {
      document.documentElement.classList.add("gtasks-ext-needs-dark-filter");
    }
  }

  // ---------------------------------------------------------------------------
  // Full Google Tasks Web App Mode (/tasks/)
  // ---------------------------------------------------------------------------

  function findTasksNavContainer() {
    const existing = document.querySelector(`[${HIDDEN_NAV_ATTR}="true"]`);
    if (existing && existing.isConnected) return existing;

    // Look for the left navigation drawer containing "All tasks" / "Starred" / list checkboxes
    const navs = Array.from(document.querySelectorAll('nav, [role="navigation"], aside'));
    for (const nav of navs) {
      if (nav.closest(`#${HOST_ID}`)) continue;
      const text = nav.textContent || "";
      if (/starred/i.test(text) && (/lists/i.test(text) || /all tasks/i.test(text))) {
        return nav;
      }
    }

    // Fallback: locate the element containing "All tasks" and walk up to the sidebar drawer
    const allEls = Array.from(document.querySelectorAll('div, section'));
    for (const el of allEls) {
      if (el.closest(`#${HOST_ID}`)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width >= 160 && rect.width <= 340 && rect.height > 250 && rect.left < 60) {
        const text = el.textContent || "";
        if (/all tasks/i.test(text) && /starred/i.test(text) && el.querySelector('input[type="checkbox"], [role="checkbox"]')) {
          return el;
        }
      }
    }
    return null;
  }

  function findNavButtonByText(nav, regex) {
    if (!nav) return null;
    const candidates = Array.from(
      nav.querySelectorAll('button, [role="button"], [role="tab"], [role="listitem"], [role="menuitem"], a')
    );
    for (const el of candidates) {
      const txt = getCleanText(el);
      if (regex.test(txt)) {
        return el;
      }
    }
    return null;
  }

  function isCheckboxChecked(cb) {
    if (!cb) return false;
    if (cb.tagName.toLowerCase() === "input") return !!cb.checked;
    return cb.getAttribute("aria-checked") === "true";
  }

  function findListCardsInMain(forceRefresh = false) {
    // Fast path: reuse cached cards if still connected to the DOM
    if (
      !forceRefresh &&
      cachedCards.length > 0 &&
      cachedCards.every((c) => c.el && c.el.isConnected)
    ) {
      return { board: cachedBoard, cards: cachedCards };
    }

    const main = document.querySelector('main, [role="main"]') || document.body;
    if (!main) return { board: null, cards: [] };

    // Locate every "Add a task" / "Add a starred task" button inside main — cheap textContent pre-filter
    // avoids calling getComputedStyle() on hundreds of task buttons.
    // Pass ignoreVisibility=true so cards hidden by our own [data-gtasks-ext-hidden-card] stay discoverable.
    const addButtons = Array.from(
      main.querySelectorAll('button, [role="button"]')
    ).filter((el) => {
      const raw = el.textContent || "";
      if (!/add a (starred )?task/i.test(raw)) return false;
      if (el.closest(`#${HOST_ID}`) || el.closest(`[${HIDDEN_NAV_ATTR}="true"]`)) return false;
      return /^add a (starred )?task$/i.test(getCleanText(el, true));
    });

    if (addButtons.length === 0) {
      cachedBoard = null;
      cachedCards = [];
      return { board: null, cards: [] };
    }

    let board = null;
    let cardElements = [];

    if (addButtons.length >= 2) {
      const ancestorsA = [];
      let n = addButtons[0].parentElement;
      while (n && n !== document.body) {
        ancestorsA.push(n);
        n = n.parentElement;
      }
      let m = addButtons[1].parentElement;
      while (m && m !== document.body) {
        if (ancestorsA.includes(m)) {
          board = m;
          break;
        }
        m = m.parentElement;
      }

      if (board) {
        cardElements = Array.from(board.children).filter((child) =>
          addButtons.some((btn) => child.contains(btn))
        );
      }
    } else {
      let node = addButtons[0].parentElement;
      let candidate = node;
      for (let d = 0; d < 8 && node && node !== main && node !== document.body; d++) {
        if (node.querySelector('h1, h2, h3, [role="heading"]')) {
          candidate = node;
          if (node.parentElement && node.parentElement !== main) {
            const pStyle = window.getComputedStyle(node.parentElement);
            if (parseFloat(pStyle.borderRadius) >= 8) {
              candidate = node.parentElement;
            }
          }
          break;
        }
        node = node.parentElement;
      }
      if (candidate) {
        board = candidate.parentElement;
        cardElements = [candidate];
      }
    }

    const cards = cardElements.map((cardEl) => {
      const heading = cardEl.querySelector('h1, h2, h3, [role="heading"]');
      const title = heading ? getCleanText(heading, true) : "";
      return { el: cardEl, title };
    });

    cachedBoard = board;
    cachedCards = cards;
    return { board, cards };
  }

  function ensureNavHidden() {
    if (!isTasksWebAppMode() || !isSidebarWidth()) return null;
    const nav = findTasksNavContainer();
    if (nav && nav.getAttribute(HIDDEN_NAV_ATTR) !== "true") {
      nav.setAttribute(HIDDEN_NAV_ATTR, "true");
    }
    return nav;
  }

  function applySingleCardView(targetListName, forceRefresh = false) {
    if (!isTasksWebAppMode() || !isSidebarWidth()) return false;
    ensureNavHidden();

    const { board, cards } = findListCardsInMain(forceRefresh);
    if (!cards.length) return false;

    if (board && board.getAttribute(BOARD_ATTR) !== "true") {
      board.setAttribute(BOARD_ATTR, "true");
    }

    // Match the target card by exact title (case-insensitive fallback)
    let matched = cards.find((c) => c.title === targetListName);
    if (!matched && targetListName) {
      const lower = targetListName.toLowerCase();
      matched = cards.find((c) => c.title.toLowerCase() === lower);
    }

    if (!matched) {
      // If Starred is active (single card without matching list name), show all present cards full-width
      if (targetListName === "Starred" && cards.length === 1) {
        cards[0].el.removeAttribute(HIDDEN_CARD_ATTR);
        cards[0].el.setAttribute(ACTIVE_CARD_ATTR, "true");
        return true;
      }
      return false;
    }

    for (const card of cards) {
      if (card === matched) {
        if (card.el.hasAttribute(HIDDEN_CARD_ATTR)) {
          card.el.removeAttribute(HIDDEN_CARD_ATTR);
        }
        if (card.el.getAttribute(ACTIVE_CARD_ATTR) !== "true") {
          card.el.setAttribute(ACTIVE_CARD_ATTR, "true");
        }
      } else {
        if (card.el.hasAttribute(ACTIVE_CARD_ATTR)) {
          card.el.removeAttribute(ACTIVE_CARD_ATTR);
        }
        if (card.el.getAttribute(HIDDEN_CARD_ATTR) !== "true") {
          card.el.setAttribute(HIDDEN_CARD_ATTR, "true");
        }
      }
    }

    // Only reset scrollLeft if actually non-zero to avoid unnecessary layout flushes
    if (board && board.scrollLeft !== 0) board.scrollLeft = 0;

    return true;
  }

  function observeTasksNav(nav) {
    if (!nav || observedNav === nav) return;
    if (navObserver) navObserver.disconnect();
    observedNav = nav;
    navObserver = new MutationObserver(() => {
      if (isBusy || !isSidebarWidth()) return;
      if (navSyncTimer) clearTimeout(navSyncTimer);
      navSyncTimer = setTimeout(() => {
        navSyncTimer = null;
        if (!isBusy && isSidebarWidth()) {
          discoverTasksWebAppLists(true);
        }
      }, 450);
    });
    navObserver.observe(nav, { childList: true, subtree: true, characterData: true });
  }

  function updateTabCountsInPlace(newLists) {
    if (!tabsContainer || tabsContainer.children.length !== newLists.length) return false;
    for (let i = 0; i < newLists.length; i++) {
      const btn = tabsContainer.children[i];
      if (!btn || btn.dataset.listName !== newLists[i].name) return false;
    }
    // Same list names & order — update counts in-place without recreating tabs
    for (let i = 0; i < newLists.length; i++) {
      const btn = tabsContainer.children[i];
      const count = newLists[i].count;
      let countSpan = btn.querySelector(".tab-count");
      if (count) {
        if (!countSpan) {
          countSpan = document.createElement("span");
          countSpan.className = "tab-count";
          btn.appendChild(countSpan);
        }
        if (countSpan.textContent !== count) {
          countSpan.textContent = count;
        }
        btn.title = `${newLists[i].name} (${count})`;
      } else if (countSpan) {
        countSpan.remove();
        btn.title = newLists[i].name;
      }
    }
    return true;
  }

  function discoverTasksWebAppLists(isLiveUpdate = false) {
    const nav = findTasksNavContainer();
    if (!nav) return false;

    const discovered = [];
    const starredEl = findNavButtonByText(nav, /^starred$/i);
    if (starredEl) {
      discovered.push({
        name: "Starred",
        count: "",
        isStarred: true,
        index: 0,
        navEl: starredEl
      });
    }

    const checkboxes = Array.from(
      nav.querySelectorAll('input[type="checkbox"], [role="checkbox"]')
    );

    const seenNames = new Set();
    checkboxes.forEach((cb, idx) => {
      const row =
        cb.closest('label, li, [role="listitem"], [role="option"], [role="treeitem"]') ||
        cb.parentElement?.parentElement ||
        cb.parentElement;
      if (!row) return;

      const { name, count } = parseNameAndCount(row);
      if (!name || seenNames.has(name)) return;
      seenNames.add(name);

      discovered.push({
        name,
        count,
        isStarred: false,
        index: idx + 1,
        checkboxEl: cb,
        rowEl: row
      });
    });

    if (discovered.length === 0) return false;

    const isStarredSelected =
      /starred/i.test(window.location.pathname) ||
      (starredEl &&
        (starredEl.getAttribute("aria-selected") === "true" ||
          starredEl.getAttribute("aria-current") === "page" ||
          starredEl.getAttribute("aria-current") === "true"));

    if (isStarredSelected) {
      activeListName = "Starred";
    } else if (!activeListName || !discovered.some((l) => l.name === activeListName)) {
      const saved = loadSavedActiveList();
      if (saved && saved !== "Starred" && discovered.some((l) => l.name === saved)) {
        activeListName = saved;
      } else {
        const firstChecked = discovered.find((l) => !l.isStarred && isCheckboxChecked(l.checkboxEl));
        activeListName = firstChecked ? firstChecked.name : discovered[0].name;
      }
    }

    lists = applySavedTabOrder(discovered);
    observeTasksNav(nav);

    if (isSidebarWidth()) {
      nav.setAttribute(HIDDEN_NAV_ATTR, "true");
      document.documentElement.classList.add("gtasks-ext-tasks-sidebar");
      ensureTopBarMounted();
      updateAccountButtonAvatar();
      if (!isLiveUpdate || !updateTabCountsInPlace(lists)) {
        renderTabs();
      }
      if (!isLiveUpdate) {
        applySingleCardView(activeListName);
      }
    } else {
      teardownSidebarLayout();
    }

    return true;
  }

  async function switchTasksWebAppList(targetList) {
    if (isBusy) return;
    const nav = findTasksNavContainer();
    if (!nav) return;

    isBusy = true;
    activeListName = targetList.name;
    saveActiveList(activeListName);
    updateActiveTabUI();

    try {
      if (targetList.isStarred) {
        const starredEl = findNavButtonByText(nav, /^starred$/i);
        if (starredEl) {
          cachedBoard = null;
          cachedCards = [];
          starredEl.click();
          for (let i = 0; i < 10; i++) {
            await sleep(40);
            ensureNavHidden();
            if (applySingleCardView("Starred", true)) break;
          }
        }
        return;
      }

      // Fast path: if this list's card is already cached & connected in <main>, switch instantly!
      if (!/starred/i.test(window.location.pathname) && applySingleCardView(targetList.name, false)) {
        return;
      }

      // If currently on Starred, return to "All tasks" view first so list cards exist in main
      const allTasksEl = findNavButtonByText(nav, /^all tasks$/i);
      const starredEl = findNavButtonByText(nav, /^starred$/i);
      const mainEl = document.querySelector('main, [role="main"]');
      const isCurrentlyStarred =
        /starred/i.test(window.location.pathname) ||
        (mainEl && /add a starred task/i.test(mainEl.textContent || "")) ||
        (starredEl &&
          (starredEl.getAttribute("aria-selected") === "true" ||
            starredEl.getAttribute("aria-current") === "page" ||
            starredEl.getAttribute("aria-current") === "true"));

      if (isCurrentlyStarred && allTasksEl) {
        cachedBoard = null;
        cachedCards = [];
        allTasksEl.click();
        for (let i = 0; i < 12; i++) {
          await sleep(40);
          ensureNavHidden();
          if (applySingleCardView(targetList.name, true)) return;
        }
      }

      // Try a fresh scan of <main> before touching checkboxes
      if (applySingleCardView(targetList.name, true)) {
        return;
      }

      // Otherwise, the list was unchecked in Google's sidebar — check its checkbox so Google mounts its card
      const freshCheckboxes = Array.from(
        nav.querySelectorAll('input[type="checkbox"], [role="checkbox"]')
      );
      for (const cb of freshCheckboxes) {
        const row =
          cb.closest('label, li, [role="listitem"], [role="option"], [role="treeitem"]') ||
          cb.parentElement?.parentElement ||
          cb.parentElement;
        if (!row) continue;
        const { name } = parseNameAndCount(row);
        if (name === targetList.name) {
          if (!isCheckboxChecked(cb)) {
            cb.click();
            if (!isCheckboxChecked(cb)) {
              dispatchClick(row);
            }
          }
          break;
        }
      }

      for (let i = 0; i < 12; i++) {
        await sleep(50);
        if (applySingleCardView(targetList.name, true)) break;
      }
    } finally {
      isBusy = false;
    }
  }

  function triggerTasksWebAppCreateList() {
    const nav = findTasksNavContainer();
    if (!nav) return;
    const createBtn = findNavButtonByText(nav, /create new list/i);
    if (createBtn) {
      createBtn.click();
      watchForDialogCloseAndResync();
    }
  }

  function teardownSidebarLayout() {
    document.documentElement.classList.remove("gtasks-ext-tasks-sidebar", "gtasks-ext-has-topbar");
    document.querySelectorAll(`[${HIDDEN_NAV_ATTR}]`).forEach((el) => el.removeAttribute(HIDDEN_NAV_ATTR));
    document.querySelectorAll(`[${HIDDEN_CARD_ATTR}]`).forEach((el) => el.removeAttribute(HIDDEN_CARD_ATTR));
    document.querySelectorAll(`[${ACTIVE_CARD_ATTR}]`).forEach((el) => el.removeAttribute(ACTIVE_CARD_ATTR));
    document.querySelectorAll(`[${BOARD_ATTR}]`).forEach((el) => el.removeAttribute(BOARD_ATTR));
  }

  // ---------------------------------------------------------------------------
  // Legacy Embed Mode (/embed/)
  // ---------------------------------------------------------------------------

  function findAppRoot() {
    if (!document.body) return null;
    for (const child of document.body.children) {
      if (child.id === HOST_ID) continue;
      if (child.tagName.toLowerCase() !== "div") continue;
      const role = child.getAttribute("role");
      if (role === "menu" || role === "dialog" || role === "listbox" || role === "alert") {
        continue;
      }
      const rect = child.getBoundingClientRect();
      if (rect.height > 150 && rect.width > 150) {
        return child;
      }
    }
    return null;
  }

  function markAppRoot() {
    const appRoot = findAppRoot();
    if (appRoot && !appRoot.classList.contains("gtasks-ext-app-root")) {
      const pos = window.getComputedStyle(appRoot).position;
      if (pos === "fixed" || pos === "absolute") {
        appRoot.classList.add("gtasks-ext-app-root");
      }
    }
  }

  function hideNativeHeader(trigger) {
    if (!trigger || !trigger.isConnected) return;
    trigger.setAttribute(HIDDEN_DROPDOWN_ATTR, "true");

    let headerCandidate = trigger;
    let node = trigger.parentElement;
    for (let depth = 0; depth < 6 && node && node !== document.body; depth++) {
      if (node.id === HOST_ID || node.classList.contains("gtasks-ext-app-root")) {
        break;
      }
      const text = node.textContent || "";
      if (/add a task/i.test(text) || node.querySelector('[role="list"], [role="listitem"]')) {
        break;
      }
      const rect = node.getBoundingClientRect();
      if (rect.height > 125) {
        break;
      }
      headerCandidate = node;
      node = node.parentElement;
    }

    if (headerCandidate && headerCandidate !== trigger) {
      headerCandidate.setAttribute(HIDDEN_HEADER_ATTR, "true");
    }
  }

  function findDropdownTrigger() {
    const existing = document.querySelector(`[${HIDDEN_DROPDOWN_ATTR}="true"]`);
    if (existing && existing.isConnected) {
      return existing;
    }

    const selectors = [
      'button[aria-haspopup="menu"]',
      'button[aria-haspopup="listbox"]',
      'button[aria-haspopup="true"]',
      '[role="button"][aria-haspopup="menu"]',
      '[role="button"][aria-haspopup="listbox"]',
      '[role="button"][aria-haspopup="true"]',
      '[role="combobox"]',
      'button[aria-expanded]',
      '[role="button"][aria-expanded]'
    ].join(", ");

    const candidates = Array.from(document.querySelectorAll(selectors));
    const scored = [];

    for (const el of candidates) {
      if (el.closest(`#${HOST_ID}`)) continue;
      if (!isElementVisible(el)) continue;

      const rect = el.getBoundingClientRect();
      if (rect.top > 180 || rect.height < 14) continue;

      const label = getCleanText(el);
      const ariaLabel = (el.getAttribute("aria-label") || "").trim();

      if (!label) continue;
      if (/^(list options|more options|sort|menu|close|settings|add a task)$/i.test(ariaLabel)) {
        continue;
      }

      let score = 0;
      if (rect.left < window.innerWidth * 0.65) score += 3;
      if (/list|switch|select|tasks/i.test(ariaLabel)) score += 3;
      if (el.querySelector("svg, [aria-hidden='true']")) score += 2;
      if (rect.top < 110) score += 2;

      scored.push({ el, score, top: rect.top, left: rect.left });
    }

    if (scored.length === 0) return null;
    scored.sort((a, b) => b.score - a.score || a.top - b.top || a.left - b.left);
    return scored[0].el;
  }

  function findOpenMenu() {
    const menus = Array.from(document.querySelectorAll('[role="menu"], [role="listbox"]'));
    for (const menu of menus) {
      if (menu.closest(`#${HOST_ID}`)) continue;
      const rect = menu.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const items = getMenuItems(menu);
      if (items.length > 0) {
        return { menu, items };
      }
    }
    return null;
  }

  function getMenuItems(menu) {
    return Array.from(
      menu.querySelectorAll('[role="menuitemradio"], [role="menuitem"], [role="option"]')
    ).filter((item) => {
      const style = window.getComputedStyle(item);
      if (style.display === "none" || style.visibility === "hidden") return false;
      const rect = item.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
  }

  function isCreateNewListItem(item, allItems, idx) {
    const text = getCleanText(item);
    const aria = item.getAttribute("aria-label") || "";
    if (/create\s+new\s+list|new\s+list/i.test(`${text} ${aria}`)) {
      return true;
    }
    const role = item.getAttribute("role");
    const hasRadios = allItems.some((i) => i.getAttribute("role") === "menuitemradio");
    if (hasRadios && role === "menuitem" && idx === allItems.length - 1) {
      return true;
    }
    return false;
  }

  async function waitForOpenMenu(timeoutMs = 500) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      const found = findOpenMenu();
      if (found) return found;
      await sleep(25);
    }
    return null;
  }

  async function waitForMenuClosed(timeoutMs = 300) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      if (!findOpenMenu()) return true;
      await sleep(25);
    }
    return !findOpenMenu();
  }

  async function activateMenuItem(item) {
    if (!item || !item.isConnected) return false;
    await sleep(140);
    if (!item.isConnected) return true;

    try {
      item.focus({ preventScroll: true });
    } catch (_) {}
    dispatchClick(item);
    if (await waitForMenuClosed(220)) return true;

    const inner = item.querySelector("span, div") || item;
    inner.click();
    if (await waitForMenuClosed(220)) return true;

    try {
      item.focus({ preventScroll: true });
    } catch (_) {}
    for (const keyInfo of [
      { key: "Enter", code: "Enter", keyCode: 13 },
      { key: " ", code: "Space", keyCode: 32 }
    ]) {
      item.dispatchEvent(
        new KeyboardEvent("keydown", { ...keyInfo, which: keyInfo.keyCode, bubbles: true, cancelable: true })
      );
      item.dispatchEvent(
        new KeyboardEvent("keyup", { ...keyInfo, which: keyInfo.keyCode, bubbles: true, cancelable: true })
      );
      if (await waitForMenuClosed(180)) return true;
    }
    return !findOpenMenu();
  }

  async function closeOpenMenu(trigger) {
    const sendEscape = (target) => {
      if (!target) return;
      for (const type of ["keydown", "keyup"]) {
        target.dispatchEvent(
          new KeyboardEvent(type, { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true })
        );
      }
    };

    const open = findOpenMenu();
    if (!open) return;

    sendEscape(open.menu);
    sendEscape(document.activeElement);
    sendEscape(document);
    await sleep(60);

    if (findOpenMenu() && trigger && trigger.isConnected) {
      trigger.click();
      await sleep(60);
    }
    if (findOpenMenu()) {
      document.body.click();
      await sleep(50);
    }
  }

  async function syncEmbedLists() {
    if (isBusy) return;
    const trigger = findDropdownTrigger();
    if (!trigger) return;

    isBusy = true;
    const rootEl = document.documentElement;
    rootEl.classList.add("gtasks-ext-probing");

    try {
      let open = findOpenMenu();
      if (!open) {
        trigger.click();
        open = await waitForOpenMenu(220);
        if (!open) {
          dispatchClick(trigger);
          open = await waitForOpenMenu(400);
        }
      }
      if (!open) return;

      const discovered = [];
      let detectedActive = "";
      const triggerText = getCleanText(trigger);

      open.items.forEach((item, idx) => {
        if (isCreateNewListItem(item, open.items, idx)) return;
        const { name, count } = parseNameAndCount(item);
        if (!name) return;

        const isChecked =
          item.getAttribute("aria-checked") === "true" ||
          item.getAttribute("aria-selected") === "true" ||
          item.classList.contains("VfPpkd-StrnGf-rymPhb-ibnC6b-OWXEXe-gk6SMd");

        if (isChecked) detectedActive = name;

        discovered.push({
          name,
          count,
          isStarred: /^starred$/i.test(name),
          index: idx
        });
      });

      await closeOpenMenu(trigger);

      if (discovered.length > 0) {
        lists = applySavedTabOrder(discovered);
        activeListName = detectedActive || triggerText || lists[0].name;
        hideNativeHeader(trigger);
        observeTrigger(trigger);
        ensureTopBarMounted();
        markAppRoot();
        renderTabs();
      }
    } finally {
      rootEl.classList.remove("gtasks-ext-probing");
      isBusy = false;
    }
  }

  async function switchEmbedList(targetList) {
    if (isBusy) return;
    const trigger = findDropdownTrigger();
    if (!trigger) return;

    isBusy = true;
    activeListName = targetList.name;
    saveActiveList(activeListName);
    updateActiveTabUI();

    const rootEl = document.documentElement;
    rootEl.classList.add("gtasks-ext-probing");

    try {
      let open = findOpenMenu();
      if (!open) {
        trigger.click();
        open = await waitForOpenMenu(220);
        if (!open) {
          dispatchClick(trigger);
          open = await waitForOpenMenu(400);
        }
      }
      if (!open) return;

      let targetItem = open.items.find((item, idx) => {
        if (isCreateNewListItem(item, open.items, idx)) return false;
        const { name } = parseNameAndCount(item);
        return name === targetList.name;
      });
      if (!targetItem && open.items[targetList.index]) {
        targetItem = open.items[targetList.index];
      }

      if (targetItem) {
        await activateMenuItem(targetItem);
        if (findOpenMenu()) await closeOpenMenu(trigger);
        await sleep(60);
        const refreshedTrigger = findDropdownTrigger();
        if (refreshedTrigger) {
          hideNativeHeader(refreshedTrigger);
          observeTrigger(refreshedTrigger);
          const actualName = getCleanText(refreshedTrigger);
          if (actualName) {
            activeListName = actualName;
            saveActiveList(activeListName);
            updateActiveTabUI();
          }
        }
      } else {
        await closeOpenMenu(trigger);
      }
    } finally {
      rootEl.classList.remove("gtasks-ext-probing");
      isBusy = false;
    }
  }

  async function triggerEmbedCreateList() {
    if (isBusy) return;
    const trigger = findDropdownTrigger();
    if (!trigger) return;

    isBusy = true;
    const rootEl = document.documentElement;
    rootEl.classList.add("gtasks-ext-probing");

    try {
      let open = findOpenMenu();
      if (!open) {
        trigger.click();
        open = await waitForOpenMenu(220);
        if (!open) {
          dispatchClick(trigger);
          open = await waitForOpenMenu(400);
        }
      }
      if (!open) return;

      const createItem = open.items.find((item, idx) =>
        isCreateNewListItem(item, open.items, idx)
      );

      if (createItem) {
        await activateMenuItem(createItem);
        watchForDialogCloseAndResync();
      } else {
        await closeOpenMenu(trigger);
      }
    } finally {
      rootEl.classList.remove("gtasks-ext-probing");
      isBusy = false;
    }
  }

  function observeTrigger(trigger) {
    if (observedTrigger === trigger) return;
    if (triggerObserver) triggerObserver.disconnect();
    observedTrigger = trigger;
    triggerObserver = new MutationObserver(() => {
      if (isBusy) return;
      const currentText = getCleanText(trigger);
      if (currentText && currentText !== activeListName) {
        activeListName = currentText;
        saveActiveList(activeListName);
        if (lists.some((l) => l.name === currentText)) {
          updateActiveTabUI();
        } else {
          scheduleSync(400);
        }
      }
    });
    triggerObserver.observe(trigger, { childList: true, subtree: true, characterData: true });
  }

  // ---------------------------------------------------------------------------
  // Unified Actions
  // ---------------------------------------------------------------------------

  function syncTaskLists() {
    updateThemeFilter();
    if (isTasksWebAppMode()) {
      discoverTasksWebAppLists();
    } else {
      syncEmbedLists();
    }
  }

  function switchToList(targetList) {
    if (isTasksWebAppMode()) {
      switchTasksWebAppList(targetList);
    } else {
      switchEmbedList(targetList);
    }
  }

  function triggerCreateNewList() {
    if (isTasksWebAppMode()) {
      triggerTasksWebAppCreateList();
    } else {
      triggerEmbedCreateList();
    }
  }

  function watchForDialogCloseAndResync() {
    const previousNames = new Set(lists.map((l) => l.name));
    let sawDialog = false;
    const observer = new MutationObserver(() => {
      const dialog = document.querySelector('[role="dialog"], [aria-modal="true"]');
      if (dialog && isElementVisible(dialog)) {
        sawDialog = true;
      } else if (sawDialog) {
        observer.disconnect();
        setTimeout(() => {
          cachedBoard = null;
          cachedCards = [];
          syncTaskLists();
          // If a brand-new list was just created, switch to it cleanly
          const created = lists.find((l) => !l.isStarred && !previousNames.has(l.name));
          if (created) {
            activeListName = created.name;
            saveActiveList(activeListName);
            updateActiveTabUI();
            if (isTasksWebAppMode()) {
              applySingleCardView(created.name, true);
            }
          }
        }, 350);
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "aria-hidden"]
    });
    setTimeout(() => observer.disconnect(), 120000);
  }

  function scheduleSync(delayMs = 400) {
    if (syncScheduled) return;
    syncScheduled = true;
    setTimeout(() => {
      syncScheduled = false;
      syncTaskLists();
    }, delayMs);
  }

  // ---------------------------------------------------------------------------
  // Scrollable Top Bar UI (Shadow DOM)
  // ---------------------------------------------------------------------------

  const SVG_NS = "http://www.w3.org/2000/svg";

  function createSvgIcon(pathD, ariaHidden = false) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    if (ariaHidden) svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", pathD);
    svg.appendChild(path);
    return svg;
  }

  function ensureTopBarMounted() {
    let host = document.getElementById(HOST_ID);
    if (host && shadowRoot) {
      document.documentElement.classList.add("gtasks-ext-has-topbar");
      return;
    }

    host = document.createElement("div");
    host.id = HOST_ID;
    shadowRoot = host.attachShadow({ mode: "open" });

    const styleEl = document.createElement("style");
    styleEl.textContent = `
        :host {
          --bar-bg: #ffffff;
          --bar-border: #dadce0;
          --tab-text: #5f6368;
          --tab-hover-bg: #f1f3f4;
          --tab-hover-text: #202124;
          --tab-active-bg: #e8f0fe;
          --tab-active-text: #1967d2;
          --btn-color: #5f6368;
          --btn-hover-bg: #f1f3f4;
          --btn-hover-color: #202124;
          --fade-color: #ffffff;
          --menu-bg: #ffffff;
          --menu-border: #dadce0;
          --menu-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
          --menu-muted: #5f6368;
          font-family: "Google Sans", Roboto, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }

        @media (prefers-color-scheme: dark) {
          :host {
            --bar-bg: #1b1b1b;
            --bar-border: #333537;
            --tab-text: #9aa0a6;
            --tab-hover-bg: #2d2e31;
            --tab-hover-text: #e8eaed;
            --tab-active-bg: #283b5c;
            --tab-active-text: #8ab4f8;
            --btn-color: #9aa0a6;
            --btn-hover-bg: #2d2e31;
            --btn-hover-color: #e8eaed;
            --fade-color: #1b1b1b;
            --menu-bg: #28292c;
            --menu-border: #3c4043;
            --menu-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
            --menu-muted: #9aa0a6;
          }
        }

        * {
          box-sizing: border-box;
        }

        .bar {
          display: flex;
          align-items: center;
          width: 100%;
          height: 42px;
          background: var(--bar-bg);
          border-bottom: 1px solid var(--bar-border);
          padding: 0 6px;
          gap: 4px;
          user-select: none;
        }

        .scroll-wrapper {
          position: relative;
          flex: 1 1 auto;
          min-width: 0;
          height: 100%;
          display: flex;
          align-items: center;
          overflow: hidden;
        }

        .scroll-wrapper::before,
        .scroll-wrapper::after {
          content: "";
          position: absolute;
          top: 0;
          bottom: 0;
          width: 14px;
          pointer-events: none;
          z-index: 2;
          opacity: 0;
          transition: opacity 0.15s ease;
        }

        .scroll-wrapper::before {
          left: 0;
          background: linear-gradient(to right, var(--fade-color), transparent);
        }

        .scroll-wrapper::after {
          right: 0;
          background: linear-gradient(to left, var(--fade-color), transparent);
        }

        .scroll-wrapper.can-scroll-left::before {
          opacity: 1;
        }

        .scroll-wrapper.can-scroll-right::after {
          opacity: 1;
        }

        .tabs {
          display: flex;
          align-items: center;
          gap: 4px;
          width: 100%;
          height: 100%;
          overflow-x: auto;
          overflow-y: hidden;
          scrollbar-width: none;
          padding: 0 2px;
          scroll-behavior: smooth;
        }

        .tabs::-webkit-scrollbar {
          display: none;
        }

        .tab {
          flex: 0 0 auto;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          height: 28px;
          padding: 0 11px;
          border: none;
          border-radius: 14px;
          background: transparent;
          color: var(--tab-text);
          font-family: inherit;
          font-size: 12.5px;
          font-weight: 500;
          line-height: 1;
          white-space: nowrap;
          cursor: pointer;
          transition: background-color 0.14s ease, color 0.14s ease;
          outline: none;
        }

        .tab:hover {
          background: var(--tab-hover-bg);
          color: var(--tab-hover-text);
        }

        .tab:focus-visible {
          box-shadow: 0 0 0 2px var(--tab-active-text);
        }

        .tab.active {
          background: var(--tab-active-bg);
          color: var(--tab-active-text);
          font-weight: 600;
        }

        .tab.dragging {
          opacity: 0.45;
        }

        .tab.drop-before {
          box-shadow: inset 2px 0 0 0 var(--tab-active-text);
        }

        .tab.drop-after {
          box-shadow: inset -2px 0 0 0 var(--tab-active-text);
        }

        .tab svg {
          width: 14px;
          height: 14px;
          flex-shrink: 0;
          fill: currentColor;
        }

        .tab-count {
          font-size: 11px;
          font-weight: 500;
          opacity: 0.72;
          margin-left: 1px;
        }

        .actions {
          flex: 0 0 auto;
          display: flex;
          align-items: center;
          gap: 2px;
          padding-left: 2px;
          border-left: 1px solid var(--bar-border);
        }

        .icon-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 28px;
          height: 28px;
          border: none;
          border-radius: 50%;
          background: transparent;
          color: var(--btn-color);
          cursor: pointer;
          padding: 0;
          transition: background-color 0.14s ease, color 0.14s ease;
          outline: none;
        }

        .icon-btn:hover {
          background: var(--btn-hover-bg);
          color: var(--btn-hover-color);
        }

        .icon-btn:focus-visible {
          box-shadow: 0 0 0 2px var(--tab-active-text);
        }

        .icon-btn svg {
          width: 16px;
          height: 16px;
          fill: currentColor;
        }

        .icon-btn img.avatar {
          width: 20px;
          height: 20px;
          border-radius: 50%;
          object-fit: cover;
          display: block;
        }

        .account-menu {
          position: fixed;
          top: 40px;
          right: 6px;
          min-width: 235px;
          max-width: calc(100vw - 12px);
          background: var(--menu-bg);
          border: 1px solid var(--menu-border);
          border-radius: 10px;
          box-shadow: var(--menu-shadow);
          padding: 6px 0;
          z-index: 10;
          display: none;
          color: var(--tab-hover-text);
          font-size: 12.5px;
        }

        .account-menu.open {
          display: block;
        }

        .account-item {
          display: flex;
          align-items: center;
          width: 100%;
          padding: 7px 12px;
          border: none;
          background: transparent;
          color: var(--tab-hover-text);
          font-family: inherit;
          font-size: 12.5px;
          text-align: left;
          cursor: pointer;
          gap: 10px;
        }

        .account-item:hover {
          background: var(--tab-hover-bg);
        }

        .account-item.current {
          color: var(--tab-active-text);
        }

        .account-avatar {
          width: 24px;
          height: 24px;
          border-radius: 50%;
          object-fit: cover;
          flex-shrink: 0;
          display: block;
        }

        .account-initial {
          width: 24px;
          height: 24px;
          border-radius: 50%;
          flex-shrink: 0;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          background: var(--tab-active-bg);
          color: var(--tab-active-text);
          font-size: 11.5px;
          font-weight: 600;
          text-transform: uppercase;
        }

        .account-meta {
          flex: 1 1 auto;
          min-width: 0;
        }

        .account-name {
          font-weight: 600;
          font-size: 12.5px;
          color: var(--tab-hover-text);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          line-height: 1.25;
        }

        .account-item.current .account-name {
          color: var(--tab-active-text);
        }

        .account-email {
          font-size: 11px;
          color: var(--menu-muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          line-height: 1.25;
        }

        .account-item svg {
          width: 15px;
          height: 15px;
          fill: currentColor;
          flex-shrink: 0;
        }

        .account-status {
          padding: 5px 12px;
          font-size: 11px;
          color: var(--menu-muted);
        }

        .account-sep {
          height: 1px;
          background: var(--menu-border);
          margin: 4px 0;
        }
    `;

    const barEl = document.createElement("div");
    barEl.className = "bar";
    barEl.setAttribute("role", "navigation");
    barEl.setAttribute("aria-label", "Task lists");

    scrollWrapper = document.createElement("div");
    scrollWrapper.className = "scroll-wrapper";

    tabsContainer = document.createElement("div");
    tabsContainer.className = "tabs";
    tabsContainer.setAttribute("role", "tablist");
    scrollWrapper.appendChild(tabsContainer);

    const actionsEl = document.createElement("div");
    actionsEl.className = "actions";

    const newListBtn = document.createElement("button");
    newListBtn.className = "icon-btn";
    newListBtn.id = "btn-new-list";
    newListBtn.title = "Create new list";
    newListBtn.setAttribute("aria-label", "Create new list");
    newListBtn.appendChild(createSvgIcon("M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"));

    const refreshBtn = document.createElement("button");
    refreshBtn.className = "icon-btn";
    refreshBtn.id = "btn-refresh-lists";
    refreshBtn.title = "Refresh task lists";
    refreshBtn.setAttribute("aria-label", "Refresh task lists");
    refreshBtn.appendChild(
      createSvgIcon(
        "M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"
      )
    );

    accountBtn = document.createElement("button");
    accountBtn.className = "icon-btn";
    accountBtn.id = "btn-account";
    accountBtn.title = "Switch Google account";
    accountBtn.setAttribute("aria-label", "Switch Google account");
    accountBtn.setAttribute("aria-haspopup", "menu");
    accountBtn.setAttribute("aria-expanded", "false");
    accountBtn.appendChild(
      createSvgIcon(
        "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 4c1.93 0 3.5 1.57 3.5 3.5S13.93 13 12 13s-3.5-1.57-3.5-3.5S10.07 6 12 6zm0 14c-2.03 0-4.43-.82-6.14-2.88C7.55 15.8 9.68 15 12 15s4.45.8 6.14 2.12C16.43 19.18 14.03 20 12 20z"
      )
    );

    actionsEl.appendChild(newListBtn);
    actionsEl.appendChild(refreshBtn);
    actionsEl.appendChild(accountBtn);

    accountMenu = document.createElement("div");
    accountMenu.className = "account-menu";
    accountMenu.setAttribute("role", "menu");

    barEl.appendChild(scrollWrapper);
    barEl.appendChild(actionsEl);

    shadowRoot.appendChild(styleEl);
    shadowRoot.appendChild(barEl);
    shadowRoot.appendChild(accountMenu);

    barEl.addEventListener(
      "wheel",
      (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.preventDefault();
          tabsContainer.scrollLeft += e.deltaY;
          updateScrollFades();
        }
      },
      { passive: false }
    );

    tabsContainer.addEventListener("scroll", updateScrollFades, { passive: true });
    tabsContainer.addEventListener("keydown", (e) => {
      const tabs = Array.from(tabsContainer.children);
      if (!tabs.length) return;
      const idx = tabs.indexOf(shadowRoot.activeElement);
      if (idx === -1) return;
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = tabs.length - 1;
      if (nextIdx !== -1) {
        e.preventDefault();
        tabs[nextIdx].focus();
        tabs[nextIdx].scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
      }
    });

    window.addEventListener(
      "resize",
      () => {
        updateScrollFades();
        const nowSidebar = isSidebarWidth();
        if (nowSidebar !== lastWasSidebarWidth) {
          lastWasSidebarWidth = nowSidebar;
          if (isTasksWebAppMode()) {
            if (nowSidebar) {
              discoverTasksWebAppLists();
            } else {
              teardownSidebarLayout();
            }
          }
        }
      },
      { passive: true }
    );

    shadowRoot.getElementById("btn-new-list").addEventListener("click", () => {
      closeAccountMenu();
      triggerCreateNewList();
    });

    shadowRoot.getElementById("btn-refresh-lists").addEventListener("click", () => {
      closeAccountMenu();
      syncTaskLists();
    });

    accountBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleAccountMenu();
    });

    document.addEventListener("click", (e) => {
      if (!accountMenu || !accountMenu.classList.contains("open")) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (!path.includes(accountMenu) && !path.includes(accountBtn)) {
        closeAccountMenu();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && accountMenu && accountMenu.classList.contains("open")) {
        closeAccountMenu();
      }
    });

    document.body.prepend(host);
    document.documentElement.classList.add("gtasks-ext-has-topbar");
    updateAccountButtonAvatar();
  }

  function updateAccountButtonAvatar() {
    if (!accountBtn) return;
    const info = getGoogleAccountInfo();
    if (info.email) {
      accountBtn.title = info.name
        ? `Switch Google account (${info.name} — ${info.email})`
        : `Switch Google account (${info.email})`;
    }
    if (info.avatarUrl && !accountBtn.querySelector("img.avatar")) {
      const img = document.createElement("img");
      img.className = "avatar";
      img.src = info.avatarUrl;
      img.alt = info.name || "Google Account";
      img.referrerPolicy = "no-referrer";
      accountBtn.replaceChildren(img);
    }
  }

  function closeAccountMenu() {
    if (!accountMenu || !accountBtn) return;
    accountMenu.classList.remove("open");
    accountBtn.setAttribute("aria-expanded", "false");
  }

  function toggleAccountMenu() {
    if (!accountMenu || !accountBtn) return;
    if (accountMenu.classList.contains("open")) {
      closeAccountMenu();
      return;
    }
    const hasAccounts = Boolean(discoveredAccounts && discoveredAccounts.length > 0);
    renderAccountMenu(!hasAccounts);
    accountMenu.classList.add("open");
    accountBtn.setAttribute("aria-expanded", "true");

    if (!hasAccounts) {
      discoverSignedInAccounts(false).then(() => {
        if (accountMenu && accountMenu.classList.contains("open")) {
          renderAccountMenu(false);
        }
      });
    }
  }

  function renderAccountMenu(isLoading = false) {
    if (!accountMenu) return;
    accountMenu.replaceChildren();
    const current = getGoogleAccountInfo();
    updateAccountButtonAvatar();

    const accountsToShow =
      discoveredAccounts && discoveredAccounts.length > 0
        ? discoveredAccounts
        : current.email || current.name
          ? [current]
          : [];

    for (const acc of accountsToShow) {
      const item = document.createElement("button");
      item.className = "account-item";
      item.setAttribute("role", "menuitemradio");
      const isCurrent = acc.index === current.index;
      item.setAttribute("aria-checked", isCurrent ? "true" : "false");
      if (isCurrent) item.classList.add("current");

      if (acc.avatarUrl) {
        const img = document.createElement("img");
        img.className = "account-avatar";
        img.src = acc.avatarUrl;
        img.alt = acc.name || acc.email || `Account ${acc.index + 1}`;
        img.referrerPolicy = "no-referrer";
        item.appendChild(img);
      } else {
        const initial = document.createElement("span");
        initial.className = "account-initial";
        initial.textContent = (acc.name || acc.email || String(acc.index + 1)).charAt(0);
        item.appendChild(initial);
      }

      const meta = document.createElement("div");
      meta.className = "account-meta";
      const nameEl = document.createElement("div");
      nameEl.className = "account-name";
      nameEl.textContent = acc.name || acc.email || `Account ${acc.index + 1}`;
      meta.appendChild(nameEl);

      if (acc.email && acc.name) {
        const emailEl = document.createElement("div");
        emailEl.className = "account-email";
        emailEl.textContent = acc.email;
        meta.appendChild(emailEl);
      }
      item.appendChild(meta);

      if (isCurrent) {
        item.appendChild(
          createSvgIcon("M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z", true)
        );
      }

      item.addEventListener("click", () => {
        closeAccountMenu();
        if (!isCurrent) {
          switchToAccountIndex(acc.index);
        }
      });

      accountMenu.appendChild(item);
    }

    if (isLoading) {
      const status = document.createElement("div");
      status.className = "account-status";
      status.textContent = "Checking signed-in accounts…";
      accountMenu.appendChild(status);
    }

    const sep = document.createElement("div");
    sep.className = "account-sep";
    accountMenu.appendChild(sep);

    const chooserBtn = document.createElement("button");
    chooserBtn.className = "account-item";
    chooserBtn.setAttribute("role", "menuitem");
    const chooserMeta = document.createElement("div");
    chooserMeta.className = "account-meta";
    const chooserLabel = document.createElement("div");
    chooserLabel.className = "account-name";
    chooserLabel.textContent = "Add / manage accounts…";
    chooserMeta.appendChild(chooserLabel);
    chooserBtn.appendChild(
      createSvgIcon(
        "M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z",
        true
      )
    );
    chooserBtn.appendChild(chooserMeta);
    chooserBtn.addEventListener("click", () => {
      closeAccountMenu();
      openGoogleAccountChooser();
    });
    accountMenu.appendChild(chooserBtn);
  }

  function updateScrollFades() {
    if (!tabsContainer || !scrollWrapper) return;
    const { scrollLeft, scrollWidth, clientWidth } = tabsContainer;
    scrollWrapper.classList.toggle("can-scroll-left", scrollLeft > 2);
    scrollWrapper.classList.toggle("can-scroll-right", scrollLeft + clientWidth < scrollWidth - 2);
  }

  function updateActiveTabUI() {
    if (!tabsContainer) return;
    let activeBtn = null;
    for (const btn of tabsContainer.children) {
      const isActive = btn.dataset.listName === activeListName;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-selected", isActive ? "true" : "false");
      if (isActive) activeBtn = btn;
    }
    if (activeBtn) {
      requestAnimationFrame(() => {
        activeBtn.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
        updateScrollFades();
      });
    }
  }

  let draggedListName = null;

  function clearDropIndicators() {
    if (!tabsContainer) return;
    for (const el of tabsContainer.children) {
      el.classList.remove("drop-before", "drop-after", "dragging");
    }
  }

  function reorderListTab(fromName, toName, placeAfter) {
    if (!fromName || !toName || fromName === toName) return;
    const fromIdx = lists.findIndex((l) => l.name === fromName);
    if (fromIdx === -1) return;
    const [moved] = lists.splice(fromIdx, 1);
    let toIdx = lists.findIndex((l) => l.name === toName);
    if (toIdx === -1) {
      lists.splice(fromIdx, 0, moved);
      return;
    }
    if (placeAfter) toIdx += 1;
    lists.splice(toIdx, 0, moved);
    saveTabOrder(lists.map((l) => l.name));
    renderTabs();
  }

  function renderTabs() {
    if (!tabsContainer) return;
    tabsContainer.replaceChildren();

    let activeBtn = null;

    for (const list of lists) {
      const btn = document.createElement("button");
      btn.className = "tab";
      btn.dataset.listName = list.name;
      btn.draggable = true;
      btn.setAttribute("role", "tab");
      const isActive = list.name === activeListName;
      btn.setAttribute("aria-selected", isActive ? "true" : "false");
      if (isActive) {
        btn.classList.add("active");
        activeBtn = btn;
      }

      if (list.isStarred) {
        btn.appendChild(
          createSvgIcon(
            "M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z",
            true
          )
        );
      }

      const labelSpan = document.createElement("span");
      labelSpan.textContent = list.name;
      btn.appendChild(labelSpan);

      if (list.count) {
        const countSpan = document.createElement("span");
        countSpan.className = "tab-count";
        countSpan.textContent = list.count;
        btn.appendChild(countSpan);
      }

      btn.title = list.count ? `${list.name} (${list.count}) — drag to reorder` : `${list.name} — drag to reorder`;
      btn.addEventListener("click", () => {
        switchToList(list);
      });

      btn.addEventListener("dragstart", (e) => {
        draggedListName = list.name;
        btn.classList.add("dragging");
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", list.name);
        }
      });

      btn.addEventListener("dragover", (e) => {
        if (!draggedListName || draggedListName === list.name) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        const rect = btn.getBoundingClientRect();
        const isRightHalf = e.clientX > rect.left + rect.width / 2;
        btn.classList.toggle("drop-after", isRightHalf);
        btn.classList.toggle("drop-before", !isRightHalf);
      });

      btn.addEventListener("dragleave", () => {
        btn.classList.remove("drop-before", "drop-after");
      });

      btn.addEventListener("drop", (e) => {
        if (!draggedListName || draggedListName === list.name) return;
        e.preventDefault();
        const rect = btn.getBoundingClientRect();
        const placeAfter = e.clientX > rect.left + rect.width / 2;
        const fromName = draggedListName;
        draggedListName = null;
        clearDropIndicators();
        reorderListTab(fromName, list.name, placeAfter);
      });

      btn.addEventListener("dragend", () => {
        draggedListName = null;
        clearDropIndicators();
      });

      tabsContainer.appendChild(btn);
    }

    if (activeBtn) {
      requestAnimationFrame(() => {
        activeBtn.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
        updateScrollFades();
      });
    } else {
      requestAnimationFrame(updateScrollFades);
    }
  }

  // ---------------------------------------------------------------------------
  // Bootstrap
  // ---------------------------------------------------------------------------

  function startDiscovery() {
    // React live to OS/Floorp dark/light theme switches
    const darkMq = window.matchMedia("(prefers-color-scheme: dark)");
    if (darkMq.addEventListener) {
      darkMq.addEventListener("change", updateThemeFilter);
    }

    let attempts = 0;
    const maxAttempts = 40;

    const tryInit = () => {
      attempts++;
      updateThemeFilter();

      if (isTasksWebAppMode()) {
        if (!isSidebarWidth()) return;
        if (discoverTasksWebAppLists()) return;
      } else {
        const trigger = findDropdownTrigger();
        if (trigger) {
          syncEmbedLists();
          return;
        }
      }

      if (attempts < maxAttempts) {
        setTimeout(tryInit, 300);
      }
    };

    tryInit();

    // Warm the signed-in accounts cache in the background shortly after initial load
    setTimeout(() => {
      discoverSignedInAccounts(false);
    }, 1500);

    const handleBodyMutations = () => {
      bodyMutationQueued = false;
      if (isBusy) return;
      if (isTasksWebAppMode()) {
        if (!isSidebarWidth()) return;
        if (lists.length === 0) {
          scheduleSync(350);
        } else {
          if (!document.getElementById(HOST_ID)) {
            ensureTopBarMounted();
            renderTabs();
          }
          if (!document.querySelector(`[${HIDDEN_NAV_ATTR}="true"]`)) {
            ensureNavHidden();
          }
          if (activeListName) {
            const missingActive = !document.querySelector(`[${ACTIVE_CARD_ATTR}="true"]`);
            const boardChanged =
              cachedBoard &&
              cachedBoard.isConnected &&
              Array.from(cachedBoard.children).some(
                (ch) =>
                  !ch.hasAttribute(ACTIVE_CARD_ATTR) &&
                  !ch.hasAttribute(HIDDEN_CARD_ATTR) &&
                  /add a (starred )?task/i.test(ch.textContent || "")
              );
            if (missingActive || boardChanged) {
              applySingleCardView(activeListName, true);
            }
          }
        }
      } else {
        if (lists.length === 0) {
          if (findDropdownTrigger()) scheduleSync(300);
        } else {
          if (!document.getElementById(HOST_ID)) {
            ensureTopBarMounted();
            renderTabs();
          }
          const trigger = findDropdownTrigger();
          if (trigger && !document.querySelector(`[${HIDDEN_HEADER_ATTR}="true"]`)) {
            hideNativeHeader(trigger);
            observeTrigger(trigger);
          }
        }
      }
    };

    const bodyObserver = new MutationObserver(() => {
      if (isBusy || bodyMutationQueued) return;
      bodyMutationQueued = true;
      requestAnimationFrame(handleBodyMutations);
    });

    if (document.body) {
      bodyObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startDiscovery, { once: true });
  } else {
    startDiscovery();
  }
})();
