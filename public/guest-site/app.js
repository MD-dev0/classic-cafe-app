// app.js - Master menu app. Vanilla JS, no libraries, works from file://.
(function(){
  'use strict';

  // ---------- Config / constants ----------
  // Config is embedded in menu-data.js by build.js so contact details work
  // both from file:// (double-click) and online - no fetch needed.
  // API mode is opt-in with <meta name="menu-source" content="api">.
  var BUILT_SNAPSHOT = (typeof menuData !== 'undefined' && menuData) || null;
  var API_MODE = isApiMetaPresent();
  var EMPTY_DATA = { items: [], categories: [], extrasCategories: [], categoryHero: {}, categoryImages: {}, picks: [], config: {} };
  var data = API_MODE ? EMPTY_DATA : (BUILT_SNAPSHOT || EMPTY_DATA);
  var cfg = (data && data.config) || {};

  var ROOT = document.documentElement;
  var THEME_KEY = 'cc-theme';
  var DEFAULT_TIMEZONE = 'Africa/Addis_Ababa';
  var DEFAULT_CURRENCY = 'Br';
  var REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)');
  var LOW_END = (navigator.hardwareConcurrency <= 4) || (navigator.connection && navigator.connection.saveData);

  // Slice 7C: customer ordering stays off in V1. One English block, matching
  // the recorded exception for the Slice 2/3A labels.
  var ORDERING_OFF_COPY = {
    note: 'Menu only — please order with staff.'
  };

  // Fallback wording for the unknown-code screen when venue copy is not
  // available (offline snapshot or failed config request).
  var LOCATION_COPY = {
    bannerPrefix: 'You are at ',
    unknownTableTitle: "We can't find that table",
    unknownRoomTitle: "We can't find that room",
    unknownBody: "That number is not one of ours. Ask your waiter and they will bring you a code that works.",
    unavailableTitle: "We can't verify that code right now",
    unavailableBody: "We couldn't check your table or room code. Please scan it again or ask a staff member."
  };

  // Config helpers: currency label and Amharic-subtitle language come from the
  // per-client config. Defaults keep legacy data files working.
  function currencyLabelFor(config) {
    var c = config && config.currency;
    if (typeof c === 'string' && c.trim()) return c.trim();
    if (c && typeof c === 'object' && c.label) return String(c.label);
    return DEFAULT_CURRENCY;
  }

  function showAmharic() {
    var langs = cfg && cfg.languages;
    if (!Array.isArray(langs)) return true;
    return langs.indexOf('am') !== -1;
  }

  var els = {
    themeToggle: document.getElementById('themeToggle'),
    header: document.getElementById('header'),
    tableBanner: document.getElementById('tableBanner'),
    menuOnlyNote: document.getElementById('menuOnlyNote'),
    unknownCode: document.getElementById('unknownCode'),
    unknownCodeTitle: document.getElementById('unknownCodeTitle'),
    unknownCodeBody: document.getElementById('unknownCodeBody'),
    chipWrap: document.querySelector('.chip-wrap'),
    menuGrid: document.getElementById('menuGrid'),
    searchInput: document.getElementById('searchInput'),
    searchClear: document.getElementById('searchClear'),
    searchCount: document.getElementById('searchCount'),
    bottomSheet: document.getElementById('bottomSheet'),
    bottomSheetClose: document.getElementById('bottomSheetClose'),
    bottomSheetContent: document.getElementById('bottomSheetContent'),
    backToTop: document.getElementById('backToTop'),
    footerContact: document.getElementById('footerContact'),
    footerSocial: document.getElementById('footerSocial'),
    footerName: document.getElementById('footerName'),
    footerTagline: document.getElementById('footerTagline'),
    footerActions: document.getElementById('footerActions'),
    footerOpenBadge: document.getElementById('footerOpenBadge'),
    footerAddress: document.getElementById('footerAddress'),
    footerHours: document.getElementById('footerHours'),
    footerDelivery: document.getElementById('footerDelivery'),
    footerCredit: document.getElementById('footerCredit'),
    footerPoweredName: document.getElementById('footerPoweredName')
  };

  // Set by buildChips so search-clear can restore the All chip.
  var activateAllChip = null;

  // ---------- Theme ----------
  function applyTheme(dark) {
    ROOT.classList.toggle('dark', dark);
    ROOT.classList.toggle('light', !dark);
    ROOT.setAttribute('data-theme', dark ? 'dark' : 'light');
    if (els.themeToggle) els.themeToggle.setAttribute('aria-pressed', dark ? 'true' : 'false');
    try { localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light'); } catch(e){ /* ignore */ }
  }

  function initTheme() {
    var saved, dark;
    try { saved = localStorage.getItem(THEME_KEY); } catch(e){ saved = null; }
    if (saved === 'dark' || saved === 'light') {
      dark = (saved === 'dark');
    } else {
      dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    applyTheme(dark);
  }

  if (els.themeToggle) {
    els.themeToggle.addEventListener('click', function(){
      var dark = ROOT.classList.contains('light');
      applyTheme(dark);
    });
  }

  // ---------- Brand colours (from palette discipline) ----------
  // Dark: charcoal base + one red + one gold. Light: cream base + one red + one gold.
  // ?perf=on / ?perf=off is a test override (useful without a low-end device).
  function perfOverride() {
    var m = String(location.search).match(/[?&]perf=(on|off)(?:&|$)/i);
    if (!m) return null;
    return m[1].toLowerCase() === 'on';
  }

  function setBrandColors() {
    // Perf mode only disables animations, transitions and backdrop-filter.
    var forced = perfOverride();
    var perf = forced === null ? (REDUCED.matches || LOW_END) : forced;
    ROOT.classList.toggle('perf-mode', perf);
  }

  // ---------- Table / room banner and unknown-code state ----------
  // The code is validated against the venue's configured locations from
  // /api/config. A code that is missing leaves the menu normal; a code that is
  // not configured, or cannot be checked because configuration is unavailable,
  // gets the unknown-code screen instead of an invented banner.
  function locationRequestFromSearch(search) {
    var params;
    try {
      if (typeof URLSearchParams === 'undefined') return null;
      params = new URLSearchParams(String(search || ''));
    } catch (e) {
      return null;
    }
    var sources = [['t', 'table'], ['table', 'table'], ['room', 'room']];
    for (var i = 0; i < sources.length; i++) {
      var key = sources[i][0];
      if (!params.has(key)) continue;
      var value = String(params.get(key) || '').trim();
      if (value) return { kind: sources[i][1], id: value };
    }
    return null;
  }

  function findConfiguredLocation(configured, kind, id) {
    if (!configured || typeof configured !== 'object') return null;
    var list = kind === 'room' ? configured.rooms : configured.tables;
    if (!Array.isArray(list)) return null;
    var wanted = String(id || '').trim().toLowerCase();
    if (!wanted) return null;
    for (var i = 0; i < list.length; i++) {
      var loc = list[i];
      if (loc && String(loc.id || '').trim().toLowerCase() === wanted) return loc;
    }
    return null;
  }

  function locationLabel(loc, kind) {
    if (loc && loc.label) return String(loc.label);
    var word = kind === 'room' ? 'Room ' : 'Table ';
    if (loc && loc.number !== undefined && loc.number !== null && String(loc.number).trim() !== '') {
      return word + String(loc.number).trim();
    }
    return word + String((loc && loc.id) || '');
  }

  function resolveLocationRequest(request, configured) {
    if (!request) return { status: 'none' };
    if (!configured || typeof configured !== 'object') {
      return { status: 'unavailable', kind: request.kind };
    }
    var loc = findConfiguredLocation(configured, request.kind, request.id);
    if (!loc) return { status: 'unknown', kind: request.kind };
    return {
      status: 'valid',
      kind: request.kind,
      id: String(loc.id),
      location: loc,
      label: locationLabel(loc, request.kind)
    };
  }

  function copyText(config, key, fallback) {
    var guest = config && config.copy && config.copy.guest;
    var value = guest && guest[key];
    if (typeof value === 'string' && value.trim()) return value;
    if (value && typeof value === 'object' && typeof value.en === 'string' && value.en.trim()) {
      return value.en;
    }
    return fallback;
  }

  function applyLocation(configured, config) {
    var request = locationRequestFromSearch(location.search);
    var result = resolveLocationRequest(request, configured);
    var banner = els.tableBanner;
    if (result.status === 'valid') {
      if (banner) {
        banner.textContent = LOCATION_COPY.bannerPrefix + result.label;
        banner.hidden = false;
      }
      ROOT.classList.remove('location-unknown');
      if (els.unknownCode) els.unknownCode.hidden = true;
      return result;
    }

    if (banner) {
      banner.textContent = '';
      banner.hidden = true;
    }
    if (result.status === 'unknown' || result.status === 'unavailable') {
      var room = result.kind === 'room';
      var title = result.status === 'unavailable'
        ? LOCATION_COPY.unavailableTitle
        : copyText(config, room ? 'locationUnknownRoomTitle' : 'locationUnknownTitle',
            room ? LOCATION_COPY.unknownRoomTitle : LOCATION_COPY.unknownTableTitle);
      var body = result.status === 'unavailable'
        ? LOCATION_COPY.unavailableBody
        : copyText(config, 'locationUnknownBody', LOCATION_COPY.unknownBody);
      if (els.unknownCodeTitle) els.unknownCodeTitle.textContent = title;
      if (els.unknownCodeBody) els.unknownCodeBody.textContent = body;
      ROOT.classList.add('location-unknown');
      if (els.unknownCode) els.unknownCode.hidden = false;
    } else {
      ROOT.classList.remove('location-unknown');
      if (els.unknownCode) els.unknownCode.hidden = true;
    }
    return result;
  }

  // ---------- Slug / price helpers ----------
  function slugify(name) {
    return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }
  function fmtPrice(n) {
    // Format as "<currency> 2495" (no thousands comma), matching build.js.
    // Returns a dash for empty or non-numeric values.
    if (n === null || n === undefined) return '—';
    return currencyLabelFor(cfg) + ' ' + Math.round(Number(n));
  }

  // ---------- API mode ----------
  function isApiMetaPresent() {
    try {
      var meta = document.querySelector('meta[name="menu-source"]');
      if (!meta) return false;
      var content = typeof meta.getAttribute === 'function' ? meta.getAttribute('content') : meta.content;
      return String(content || '').trim().toLowerCase() === 'api';
    } catch (e) {
      return false;
    }
  }

  function clonePlain(obj) {
    var out = {};
    if (!obj || typeof obj !== 'object') return out;
    Object.keys(obj).forEach(function(k){ out[k] = obj[k]; });
    return out;
  }

  // Built menu-data.js snapshot used when the API fails or times out.
  // Stock fields are removed so a fallback shows nothing about stock.
  function copyBuiltForFallback() {
    var snap = BUILT_SNAPSHOT || {};
    var items = (Array.isArray(snap.items) ? snap.items : []).map(function(it){
      var copy = clonePlain(it);
      delete copy.stock;
      copy.status = 'available';
      return copy;
    });
    return {
      config: clonePlain(snap.config),
      categories: Array.isArray(snap.categories) ? snap.categories.slice() : [],
      extrasCategories: Array.isArray(snap.extrasCategories) ? snap.extrasCategories.slice() : [],
      picks: Array.isArray(snap.picks) ? snap.picks.slice() : [],
      status: clonePlain(snap.status),
      categoryImages: clonePlain(snap.categoryImages),
      categoryHero: clonePlain(snap.categoryHero),
      items: items
    };
  }

  function finiteNumber(n) {
    return typeof n === 'number' && n === n && n !== Infinity && n !== -Infinity;
  }

  function apiPrice(raw, currency) {
    var label = currency || DEFAULT_CURRENCY;
    if (raw === null || raw === undefined || raw === '') return { price: null, price_fmt: '—' };
    var n = Number(raw);
    if (!finiteNumber(n)) return { price: null, price_fmt: '—' };
    var rounded = Math.round(n);
    return { price: rounded, price_fmt: label + ' ' + rounded };
  }

  function setApiSocialValue(config, key, value) {
    var k = String(key || '').trim().toLowerCase();
    if (k.charAt(0) === '@') k = k.slice(1);
    if (k === 'instagram' || k === 'tiktok' || k === 'facebook' || k === 'telegram') {
      config[k] = String(value).trim();
    }
  }

  function applyApiSocial(config, social) {
    if (!social) return;
    if (Array.isArray(social)) {
      social.forEach(function(entry){
        if (!entry || typeof entry !== 'object') return;
        var key = entry.platform || entry.name || entry.type || entry.network || entry.key;
        var value = entry.url || entry.href || entry.handle || entry.value || entry.username;
        if (key && value) setApiSocialValue(config, key, value);
      });
      return;
    }
    if (typeof social !== 'object') return;
    Object.keys(social).forEach(function(key){
      var value = social[key];
      if (value && typeof value === 'object') {
        value = value.url || value.href || value.handle || value.value || value.username || '';
      }
      if (value) setApiSocialValue(config, key, value);
    });
  }

  function mapApiBrand(brand, builtConfig) {
    var config = clonePlain(builtConfig);
    brand = brand || {};
    if (brand.name !== undefined) config.name = brand.name ? String(brand.name) : '';
    if (brand.hours !== undefined) {
      var h = brand.hours;
      if (h && h.open && h.close) {
        config.hours = [{ days: 'Daily', open: String(h.open), close: String(h.close) }];
      } else {
        config.hours = [];
      }
    }
    if (brand.timezone !== undefined) config.timezone = brand.timezone ? String(brand.timezone) : '';
    if (brand.social !== undefined) {
      config.telegram = '';
      config.instagram = '';
      config.tiktok = '';
      config.facebook = '';
      applyApiSocial(config, brand.social);
    }
    if (brand.creditUrl !== undefined) config.creditUrl = brand.creditUrl ? String(brand.creditUrl) : '';
    return config;
  }

  function builtItemLookup(snapshot) {
    var bySlug = {};
    var byName = {};
    var items = (snapshot && Array.isArray(snapshot.items)) ? snapshot.items : [];
    items.forEach(function(it){
      if (!it) return;
      if (it.slug && !bySlug[it.slug]) bySlug[it.slug] = it;
      if (it.name && !byName[it.name]) byName[it.name] = it;
    });
    return { bySlug: bySlug, byName: byName };
  }

  function mapApiToMenuData(api, snapshot) {
    var builtConfig = (snapshot && snapshot.config) || {};
    var config = mapApiBrand(api && api.brand, builtConfig);
    var addonNames = { 'Extras': true, 'Take Away': true };
    var categoryById = {};
    var categories = [];
    var extrasCategories = [];
    var categoryImages = {};
    var seenCategories = {};
    (Array.isArray(api && api.categories) ? api.categories : []).forEach(function(cat){
      if (!cat) return;
      var id = cat.id !== undefined && cat.id !== null ? String(cat.id) : '';
      var name = cat.name !== undefined && cat.name !== null ? String(cat.name) : '';
      if (!name) return;
      if (id) categoryById[id] = name;
      if (seenCategories[name]) return;
      seenCategories[name] = true;
      if (addonNames[name]) {
        extrasCategories.push(name);
      } else {
        categories.push(name);
        var builtCategoryImages = (snapshot && snapshot.categoryImages) || {};
        categoryImages[name] = builtCategoryImages[name] || null;
      }
    });

    var lookup = builtItemLookup(snapshot);
    var items = (Array.isArray(api && api.items) ? api.items : []).map(function(it){
      it = it || {};
      var rawName = it.name !== undefined && it.name !== null ? String(it.name) : '';
      var slug = it.slug ? String(it.slug) : slugify(rawName || it.id || '');
      var builtItem = lookup.bySlug[slug] || lookup.byName[rawName] || null;
      var builtImage = builtItem && builtItem.image ? builtItem.image : null;
      var categoryId = it.categoryId !== undefined && it.categoryId !== null ? String(it.categoryId) : '';
      var category = categoryById[categoryId];
      if (category === undefined) category = '';
      var price = apiPrice(it.price, currencyLabelFor(config));
      var cardUrl = it.cardPhotoUrl;
      var largeUrl = it.largePhotoUrl;
      var cardImage = (cardUrl !== null && cardUrl !== undefined && cardUrl !== '') ? String(cardUrl) : builtImage;
      var largeImage = (largeUrl !== null && largeUrl !== undefined && largeUrl !== '') ? String(largeUrl) : builtImage;
      var stockRaw = it.stock;
      var stock = (stockRaw === null || stockRaw === undefined) ? '' : String(stockRaw).trim().toLowerCase();
      var description = (it.description !== undefined && it.description !== null) ? String(it.description) : null;
      return {
        id: it.id,
        name: rawName,
        name_am: it.name_am ? String(it.name_am) : '',
        category: category,
        price: price.price,
        price_fmt: price.price_fmt,
        featured: !!it.featured,
        slug: slug,
        image: cardImage,
        largeImage: largeImage,
        description: description,
        status: 'available',
        stock: stock
      };
    });

    return {
      config: config,
      categories: categories,
      extrasCategories: extrasCategories,
      picks: [],
      status: {},
      categoryImages: categoryImages,
      categoryHero: {},
      items: items,
      updatedAt: api && api.updatedAt
    };
  }

  function isApiMenuShape(json) {
    return !!(json && typeof json === 'object' && Array.isArray(json.categories) && Array.isArray(json.items));
  }

  // Fetch /api/config for the configured locations with the same 3-second
  // timeout. Resolves null on any failure, which leaves a supplied code
  // unverified rather than silently accepting it.
  function fetchApiConfig() {
    return new Promise(function(resolve){
      var settled = false;
      var timer = null;
      var controller = null;
      function finish(ok, payload) {
        if (settled) return;
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (!ok && controller) {
          try { controller.abort(); } catch (e) { /* ignore */ }
        }
        resolve(ok ? payload : null);
      }
      timer = setTimeout(function(){
        timer = null;
        finish(false, null);
      }, 3000);
      if (typeof fetch !== 'function') {
        finish(false, null);
        return;
      }
      var opts = { method: 'GET', headers: { Accept: 'application/json' } };
      try {
        if (typeof AbortController === 'function') {
          controller = new AbortController();
          opts.signal = controller.signal;
        }
      } catch (e) {
        controller = null;
      }
      var request;
      try {
        request = fetch('/api/config', opts);
      } catch (e) {
        finish(false, null);
        return;
      }
      Promise.resolve(request).then(function(response){
        if (!response || response.ok === false || (typeof response.status === 'number' && response.status >= 400)) {
          throw new Error('Config API request failed');
        }
        return response.json();
      }).then(function(json){
        if (!json || typeof json !== 'object' || !json.locations || typeof json.locations !== 'object') {
          throw new Error('Invalid config API response');
        }
        finish(true, json);
      }).catch(function(){
        finish(false, null);
      });
    });
  }

  // Choose between the live API menu and the built snapshot. The fallback
  // strips floor stock so an offline menu never shows a stale badge.
  function resolveMenuData(api, snapshot) {
    if (api) {
      try {
        return mapApiToMenuData(api, snapshot);
      } catch (e) {
        return copyBuiltForFallback();
      }
    }
    return copyBuiltForFallback();
  }

  // Fetch /api/public/menu with a hard 3-second timeout. Resolves null on any failure.
  function fetchApiMenu() {
    return new Promise(function(resolve){
      var settled = false;
      var timer = null;
      var controller = null;
      function finish(ok, payload) {
        if (settled) return;
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (!ok && controller) {
          try { controller.abort(); } catch (e) { /* ignore */ }
        }
        resolve(ok ? payload : null);
      }
      timer = setTimeout(function(){
        timer = null;
        finish(false, null);
      }, 3000);
      if (typeof fetch !== 'function') {
        finish(false, null);
        return;
      }
      var opts = { method: 'GET', headers: { Accept: 'application/json' } };
      try {
        if (typeof AbortController === 'function') {
          controller = new AbortController();
          opts.signal = controller.signal;
        }
      } catch (e) {
        controller = null;
      }
      var request;
      try {
        request = fetch('/api/public/menu', opts);
      } catch (e) {
        finish(false, null);
        return;
      }
      Promise.resolve(request).then(function(response){
        if (!response || response.ok === false || (typeof response.status === 'number' && response.status >= 400)) {
          throw new Error('Menu API request failed');
        }
        return response.json();
      }).then(function(json){
        if (!isApiMenuShape(json)) throw new Error('Invalid menu API response');
        finish(true, json);
      }).catch(function(){
        finish(false, null);
      });
    });
  }

  // ---------- Build category chips ----------
  function buildChips() {
    if (!els.chipWrap) return;
    var html = '<button class="chip chip-active" role="tab" aria-selected="true" data-cat="">All</button>';
    data.categories.forEach(function(cat){
      var catFile = data.categoryImages && data.categoryImages[cat] ? data.categoryImages[cat] : null;
      // build.js emits the full relative URL (e.g. images/categories/pizza.jpg).
      var catImg = catFile || null;
      if (catImg) {
        // Image chip: 56px rounded thumbnail above the label.
        html += '<button class="chip" role="tab" aria-selected="false" data-cat="' + escAttr(cat) + '">' +
          '<img class="chip-img-thumb" src="' + escAttr(catImg) + '" alt="' + escAttr(cat) + '" width="56" height="56" loading="lazy" decoding="async">' +
          '<span class="chip-label">' + escHtml(cat) + '</span>' +
          '</button>';
      } else {
        // Missing category image -> round soft-gold placeholder with first letter.
        var letter = String(cat).charAt(0).toUpperCase();
        html += '<button class="chip" role="tab" aria-selected="false" data-cat="' + escAttr(cat) + '">' +
          '<span class="chip-placeholder">' + escHtml(letter) + '</span>' +
          '<span class="chip-label">' + escHtml(cat) + '</span>' +
          '</button>';
      }
    });
    els.chipWrap.innerHTML = html;

    var chips = els.chipWrap.querySelectorAll('.chip');
    var underline = document.createElement('span');
    underline.className = 'chip-underline';
    els.chipWrap.appendChild(underline);

    var activeChip = chips[0];
    function placeUnderline(el) {
      if (!el) return;
      var r = el.getBoundingClientRect();
      var wr = els.chipWrap.getBoundingClientRect();
      underline.style.transform = 'translateX(' + (r.left - wr.left) + 'px)';
      underline.style.width = r.width + 'px';
    }
    placeUnderline(activeChip);

    function setActive(el) {
      if (!el) return;
      chips.forEach(function(c){
        c.classList.remove('chip-active');
        c.setAttribute('aria-selected', 'false');
        c.tabIndex = -1;
      });
      el.classList.add('chip-active');
      el.setAttribute('aria-selected', 'true');
      el.tabIndex = 0;
      activeChip = el;
      underline.style.display = '';
      placeUnderline(el);
      // scroll chip into view
      try { el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' }); } catch(e){}
    }

    activateAllChip = function(){ setActive(chips[0]); };

    chips.forEach(function(chip){
      chip.addEventListener('click', function(){
        var cat = chip.getAttribute('data-cat') || '';
        clearSearchState();
        setActive(chip);
        if (cat) renderMenu(cat);
        else renderAll();
      });
      // keyboard
      chip.addEventListener('keydown', function(e){
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          chip.click();
        }
      });
    });

    // reposition underline on resize
    window.addEventListener('resize', function(){ placeUnderline(activeChip); });
  }

  // ---------- Render menu ----------
  function renderMenu(filterCat) {
    if (!els.menuGrid) return;
    var frag = document.createDocumentFragment();
    var shown = 0;

    data.categories.forEach(function(cat){
      if (filterCat && cat !== filterCat) return;
      var catItems = data.items.filter(function(it){ return it.category === cat; });
      if (catItems.length === 0) return;

      shown++;

      // Category heading
      var h2 = document.createElement('h2');
      h2.className = 'cat-heading';
      h2.id = 'cat-' + slugify(cat);
      h2.textContent = cat;
      frag.appendChild(h2);

      // Picture cards first
      catItems.forEach(function(it){
        if (it.image) {
          frag.appendChild(makeItemCard(it));
        }
      });

      // Compact full-width rows for items without a picture, shown after the picture cards
      catItems.forEach(function(it){
        if (!it.image) {
          frag.appendChild(makeTextRow(it));
        }
      });
    });

    els.menuGrid.innerHTML = '';
    els.menuGrid.appendChild(frag);

    if (shown === 0) {
      els.menuGrid.innerHTML = '<p class="empty">No items found.</p>';
    }

    // re-bind tap handlers
    bindItemTaps();
    attachLazyImages(els.menuGrid);
  }

  // ---------- Today's picks ----------
  // Render a horizontal "Today's picks" row above the first category. Hidden when empty.
  function renderPicks() {
    var picksContainer = document.getElementById('picksRow');
    if (!data.picks || !data.picks.length) {
      if (picksContainer) picksContainer.style.display = 'none';
      return;
    }
    if (!picksContainer) {
      picksContainer = document.createElement('div');
      picksContainer.id = 'picksRow';
      picksContainer.className = 'picks-row';
      var h2 = document.createElement('h2');
      h2.className = 'cat-heading';
      h2.textContent = "Today's picks";
      picksContainer.appendChild(h2);
      var list = document.createElement('div');
      list.className = 'picks-list';
      picksContainer.appendChild(list);
      // Insert above the first category in the menu grid.
      if (els.menuGrid) els.menuGrid.insertBefore(picksContainer, els.menuGrid.firstChild);
    } else {
      picksContainer.style.display = '';
    }
    var list = picksContainer.querySelector('.picks-list');
    list.innerHTML = '';
    data.picks.forEach(function(slug){
      var it = data.items.find(function(x){ return x.slug === slug; });
      if (!it) return;
      var card = makeItemCard(it);
      // Picks row cards are horizontal: keep card style but lay out side by side.
      card.style.flex = '0 0 auto';
      card.style.width = 'min(260px, 92vw)';
      list.appendChild(card);
    });
    bindItemTaps();
    attachLazyImages(list);
  }

  // Status tag HTML: 'low' -> "Running low", 'soldout' -> "Sold out", 'available' -> nothing.
  function statusTag(it) {
    if (it.status === 'low') return '<span class="status-tag status-low">Running low</span>';
    if (it.status === 'soldout') return '<span class="status-tag status-soldout">Sold out</span>';
    return '';
  }

  // Stock badges are driven by the item's optional stock field only:
  // 'low' -> "Running low", 'finished' -> "Finished today". Missing/unknown -> no badge.
  function stockState(it) {
    var s = String((it && it.stock) || '').toLowerCase();
    return (s === 'low' || s === 'finished') ? s : '';
  }

  function stockTag(it) {
    var s = stockState(it);
    if (s === 'low') return '<span class="stock-badge stock-low">Running low</span>';
    if (s === 'finished') return '<span class="stock-badge stock-finished">Finished today</span>';
    return '';
  }

  function makeItemCard(it) {
    var stock = stockState(it);
    var soldout = it.status === 'soldout';
    var ariaStock = stock === 'low' ? ', running low' : (stock === 'finished' ? ', finished today' : '');
    var article = document.createElement('article');
    article.className = 'menu-card' + (soldout ? ' soldout' : '') + (stock === 'finished' ? ' stock-finished' : '') + (LOW_END || REDUCED.matches ? ' perf' : '');
    article.setAttribute('data-slug', it.slug);
    article.setAttribute('data-category', it.category);
    article.tabIndex = 0;
    article.setAttribute('role', 'button');
    article.setAttribute('aria-label', it.name + ', ' + it.price_fmt + ariaStock + (soldout ? ', sold out' : ''));

    var imgHtml = '';
    if (it.image) {
      imgHtml = '<div class="card-media"><img class="card-img lazy" src="data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%22400%22 height=%22300%22></svg>" data-src="' + escAttr(it.image) + '" width="400" height="300" alt="' + escAttr(it.name) + '" loading="lazy" decoding="async"></div>';
    }

    article.innerHTML = '' +
      imgHtml +
      '<div class="card-body">' +
      stockTag(it) +
      '<h3 class="card-name"><span class="name-text">' + escHtml(it.name) + '</span></h3>' +
      '<p class="card-price">' + escHtml(it.price_fmt) + '</p>' +
      '</div>';

    return article;
  }

  // Text rows have no image, so they open no sheet and show no arrow (bug 8).
  function makeTextRow(it) {
    var stock = stockState(it);
    var soldout = it.status === 'soldout';
    var ariaStock = stock === 'low' ? ', running low' : (stock === 'finished' ? ', finished today' : '');
    var div = document.createElement('div');
    div.className = 'menu-row' + (soldout ? ' soldout' : '') + (stock === 'finished' ? ' stock-finished' : '') + (LOW_END || REDUCED.matches ? ' perf' : '');
    div.setAttribute('data-slug', it.slug);
    div.setAttribute('data-category', it.category);
    div.tabIndex = 0;
    div.setAttribute('role', 'button');
    div.setAttribute('aria-label', it.name + ', ' + it.price_fmt + ariaStock + (soldout ? ', sold out' : ''));

    var nameAmHtml = (it.name_am && showAmharic()) ? '<p class="name-am">' + escHtml(it.name_am) + '</p>' : '';
    var descHtml = it.description ? '<p class="card-desc">' + escHtml(it.description) + '</p>' : '';

    div.innerHTML = '' +
      '<div class="row-name">' +
      '<div class="card-name-col">' +
      stockTag(it) +
      '<h3 class="card-name"><span class="name-text">' + escHtml(it.name) + '</span></h3>' +
      nameAmHtml +
      '</div>' +
      '<p class="card-price">' + escHtml(it.price_fmt) + '</p>' +
      '</div>';

    return div;
  }

  // ---------- Extras / Take Away blocks ----------
  function renderExtras() {
    if (!els.menuGrid) return;
    var frag = document.createDocumentFragment();
    var any = false;

    data.extrasCategories.forEach(function(cat){
      var catItems = data.items.filter(function(it){ return it.category === cat; });
      if (catItems.length === 0) return;
      any = true;

      var h2 = document.createElement('h2');
      h2.className = 'cat-heading cat-heading-extras';
      h2.id = 'cat-' + slugify(cat);
      h2.textContent = cat;
      frag.appendChild(h2);

      if (cat === 'Extras') {
        // Extras items with an image appear as normal picture cards;
        // items without an image use compact full-width rows.
        catItems.forEach(function(it){
          if (it.image) frag.appendChild(makeItemCard(it));
        });
        catItems.forEach(function(it){
          if (!it.image) frag.appendChild(makeTextRow(it));
        });
      } else {
        // Take Away stays a compact list only (name left, price right).
        var list = document.createElement('div');
        list.className = 'addon-list';
        catItems.forEach(function(it){
          var item = document.createElement('div');
          item.className = 'addon-item';
          item.setAttribute('aria-label', it.name + ', ' + it.price_fmt);
          var am = (it.name_am && showAmharic()) ? '<span class="name-am">' + escHtml(it.name_am) + '</span>' : '';
          item.innerHTML = '' +
            '<span class="addon-name">' + escHtml(it.name) + am + '</span>' +
            '<span class="addon-price">' + escHtml(it.price_fmt) + '</span>';
          list.appendChild(item);
        });
        frag.appendChild(list);
      }
    });

    if (any) {
      els.menuGrid.appendChild(frag);
    }
    bindItemTaps();
    attachLazyImages(els.menuGrid);
  }

  // Full unfiltered menu: main categories followed by Extras/Take Away.
  function renderAll() {
    renderMenu('');
    renderExtras();
  }

  // ---------- Search ----------
  function escapeRegExp(s){ return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function renderSearch(term) {
    var filtered = data.items;
    if (term) {
      var re = new RegExp(escapeRegExp(term), 'i');
      filtered = data.items.filter(function(it){
        return re.test(it.name) || (showAmharic() && it.name_am && re.test(it.name_am));
      });
    }

    if (els.searchCount) {
      els.searchCount.textContent = term
        ? filtered.length + ' item' + (filtered.length === 1 ? '' : 's') + ' found'
        : '';
    }

    if (!filtered.length) {
      els.menuGrid.innerHTML = '<p class="empty">No items match "' + escHtml(term) + '".</p>';
      return;
    }

    // Preserve category order but only show matching categories.
    var frag = document.createDocumentFragment();
    var lastCat = null;
    var searchCategories = data.categories.concat(data.extrasCategories || []);
    searchCategories.forEach(function(cat){
      var catItems = filtered.filter(function(it){ return it.category === cat; });
      if (catItems.length === 0) return;
      if (lastCat !== cat) {
        var h2 = document.createElement('h2');
        h2.className = 'cat-heading';
        h2.textContent = cat;
        frag.appendChild(h2);
        lastCat = cat;
      }
      catItems.forEach(function(it){
        var card = it.image ? makeItemCard(it) : makeTextRow(it);
        frag.appendChild(card);
      });
    });
    els.menuGrid.innerHTML = '';
    els.menuGrid.appendChild(frag);
    bindItemTaps();
    attachLazyImages(els.menuGrid);
  }

  function highlightMatches(term) {
    if (!term) {
      document.querySelectorAll('.mark').forEach(function(m){
        var p = m.parentNode;
        p.insertBefore(document.createTextNode(m.textContent), m);
        p.removeChild(m);
      });
      return;
    }
    var re = new RegExp('(' + escapeRegExp(term) + ')', 'gi');
    document.querySelectorAll('.name-text, .name-am').forEach(function(el){
      var text = el.textContent;
      el.innerHTML = text.replace(re, '<mark>$1</mark>');
    });
  }

  // While a search is active, no category chip is active; clearing restores scroll-spy.
  function deactivateChips() {
    if (!els.chipWrap) return;
    els.chipWrap.querySelectorAll('.chip').forEach(function(c){
      c.classList.remove('chip-active');
      c.setAttribute('aria-selected', 'false');
      c.tabIndex = -1;
    });
    var underline = els.chipWrap.querySelector('.chip-underline');
    if (underline) underline.style.display = 'none';
  }

  function clearSearchState() {
    if (els.searchInput) els.searchInput.value = '';
    if (els.searchClear) els.searchClear.hidden = true;
    if (els.searchCount) els.searchCount.textContent = '';
    highlightMatches('');
  }

  if (els.searchInput) {
    els.searchInput.addEventListener('input', function(){
      var term = els.searchInput.value.trim();
      if (!term) {
        clearSearchState();
        renderAll();
        if (activateAllChip) activateAllChip();
        return;
      }
      if (els.searchClear) els.searchClear.hidden = false;
      renderSearch(term);
      highlightMatches(term);
      deactivateChips();
    });
    if (els.searchClear) {
      els.searchClear.addEventListener('click', function(){
        clearSearchState();
        renderAll();
        if (activateAllChip) activateAllChip();
      });
    }
  }

  // ---------- Bottom sheet ----------
  function sheetImageFor(it) {
    if (!it) return null;
    return Object.prototype.hasOwnProperty.call(it, 'largeImage') ? it.largeImage : it.image;
  }

  var sheetTrigger = null;

  function openBottomSheet(it) {
    sheetTrigger = document.activeElement && document.activeElement !== document.body
      ? document.activeElement : null;
    var sheetImg = sheetImageFor(it);
    var hasImg = !!sheetImg;
    var imgHtml = '';
    if (hasImg) {
      imgHtml = '<img class="sheet-img lazy" src="data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%22400%22 height=%22400%22></svg>" data-src="' + escAttr(sheetImg) + '" width="400" height="400" alt="' + escAttr(it.name) + '">';
    }
    var amHtml = (it.name_am && showAmharic()) ? '<p class="sheet-name-am">' + escHtml(it.name_am) + '</p>' : '';
    var featuredHtml = it.featured ? '<span class="sheet-featured">Signature item</span>' : '';
    var stockHtml = stockTag(it);
    var sheetDescHtml = it.description ? '<p class="sheet-desc-full">' + escHtml(it.description) + '</p>' : '';

    els.bottomSheetContent.innerHTML = '' +
      (hasImg ? '<div class="sheet-media">' + imgHtml + '</div>' : '') +
      '<div class="sheet-body">' +
      '<div class="sheet-header">' +
      '<h2 class="sheet-name"><span class="name-text">' + escHtml(it.name) + '</span></h2>' +
      amHtml +
      featuredHtml +
      stockHtml +
      '<p class="sheet-price">' + escHtml(it.price_fmt) + '</p>' +
      sheetDescHtml +
      '</div>' +
      '</div>';
    els.bottomSheet.hidden = false;
    ROOT.classList.add('sheet-open');
    // lazy load sheet image
    var img = els.bottomSheetContent.querySelector('.sheet-img');
    if (img) loadLazy(img);
    if (els.bottomSheetClose) {
      try { els.bottomSheetClose.focus(); } catch (e) { /* ignore */ }
    }
  }

  function closeBottomSheet() {
    if (els.bottomSheet) {
      var wasOpen = !els.bottomSheet.hidden;
      els.bottomSheet.hidden = true;
      ROOT.classList.remove('sheet-open');
      if (wasOpen && sheetTrigger && typeof sheetTrigger.focus === 'function') {
        try { sheetTrigger.focus(); } catch (e) { /* ignore */ }
      }
      sheetTrigger = null;
    }
  }

  function bindItemTaps() {
    var items = document.querySelectorAll('.menu-card, .menu-row');
    items.forEach(function(el){
      // remove old listeners by cloning? We use a single delegated approach instead below.
    });
    // Use delegation on the grid instead.
  }

  // Delegated tap/click on menu grid
  if (els.menuGrid) {
    els.menuGrid.addEventListener('click', function(e){
      var card = e.target.closest('.menu-card, .menu-row');
      if (!card) return;
      e.preventDefault();
      var slug = card.getAttribute('data-slug');
      var cat = card.getAttribute('data-category');
      var it = data.items.find(function(x){ return x.slug === slug && x.category === cat; });
      // Only items with an image or a description open a sheet.
      if (it && (it.image || sheetImageFor(it) || it.description)) openBottomSheet(it);
    });
    els.menuGrid.addEventListener('keydown', function(e){
      if (e.key === 'Enter' || e.key === ' ') {
        var card = e.target.closest('.menu-card, .menu-row');
        if (card) {
          e.preventDefault();
          card.click();
        }
      }
    });
  }

  // Press feedback: scale to 0.98 on tap (disabled in perf/reduced mode)
  if (els.menuGrid) {
    els.menuGrid.addEventListener('mousedown', function(e){
      var card = e.target.closest('.menu-card, .menu-row');
      if (card && !ROOT.classList.contains('perf-mode')) card.classList.add('pressed');
    });
    els.menuGrid.addEventListener('mouseup', function(e){
      var card = e.target.closest('.menu-card, .menu-row');
      if (card) card.classList.remove('pressed');
    });
    els.menuGrid.addEventListener('mouseleave', function(e){
      var card = e.target.closest('.menu-card, .menu-row');
      if (card) card.classList.remove('pressed');
    });
    els.menuGrid.addEventListener('touchstart', function(e){
      var card = e.target.closest('.menu-card, .menu-row');
      if (card && !ROOT.classList.contains('perf-mode')) card.classList.add('pressed');
    }, { passive: true });
    els.menuGrid.addEventListener('touchend', function(e){
      document.querySelectorAll('.pressed').forEach(function(c){ c.classList.remove('pressed'); });
    }, { passive: true });
  }

  if (els.bottomSheetClose) {
    els.bottomSheetClose.addEventListener('click', closeBottomSheet);
    els.bottomSheet.addEventListener('click', function(e){
      if (e.target === els.bottomSheet) closeBottomSheet();
    });
    document.addEventListener('keydown', function(e){
      if ((e.key === 'Escape' || e.key === 'Esc') && els.bottomSheet && !els.bottomSheet.hidden) {
        closeBottomSheet();
      }
    });
  }

  // ---------- Lazy loading ----------
  // Mark an image visible only when the browser has real pixels for it.
  // Checking complete/naturalWidth here also covers images restored from cache.
  function markImageLoaded(img) {
    if (img.complete && img.naturalWidth > 0) img.classList.add('loaded');
  }

  // A failed image removes its media area, so the card becomes a normal text row
  // instead of leaving an empty beige placeholder.
  function removeImageArea(img) {
    var area = img.closest('.card-media, .sheet-media');
    if (!area) {
      img.remove();
      return;
    }
    var card = area.closest('.menu-card');
    area.remove();
    if (card) card.classList.remove('hero');
  }

  function loadLazy(img) {
    if (!img || img.classList.contains('loaded') || img.classList.contains('failed')) return;
    var src = img.getAttribute('data-src');
    if (!src) {
      removeImageArea(img);
      return;
    }
    img.onload = function(){
      img.onload = null;
      img.onerror = null;
      markImageLoaded(img);
    };
    img.onerror = function(){
      img.onload = null;
      img.onerror = null;
      img.classList.add('failed');
      removeImageArea(img);
    };
    img.src = src;
    // Cached success or cached failure: the load/error event may already be over.
    if (img.complete) {
      if (img.naturalWidth > 0) markImageLoaded(img);
      else removeImageArea(img);
    }
  }

  var lazyObserver = null;
  if ('IntersectionObserver' in window && !LOW_END) {
    lazyObserver = new IntersectionObserver(function(entries){
      entries.forEach(function(entry){
        if (entry.isIntersecting) {
          loadLazy(entry.target);
          lazyObserver.unobserve(entry.target);
        }
      });
    }, { rootMargin: '200px' });
  }

  // Called after every render so newly created cards are actually observed.
  function attachLazyImages(scope) {
    var root = scope || document;
    root.querySelectorAll('img.lazy').forEach(function(img){
      if (img.classList.contains('loaded') || img.classList.contains('failed')) return;
      if (lazyObserver) lazyObserver.observe(img);
      else loadLazy(img);
    });
  }

  // ---------- Scroll spy + back-to-top ----------
  var ticking = false;
  var bttLastY = 0;
  var bttTimer = null;
  var bttShowThreshold = 0;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function(){
      var scrolled = window.pageYOffset || document.documentElement.scrollTop;
      if (els.backToTop) {
        if (bttShowThreshold === 0) bttShowThreshold = Math.floor(window.innerHeight * 1.5);
        var scrollingDown = scrolled > bttLastY;
        var shouldShow = scrolled > bttShowThreshold && !scrollingDown;
        if (shouldShow) {
          els.backToTop.style.opacity = "1";
          els.backToTop.style.pointerEvents = "auto";
          if (bttTimer) { clearTimeout(bttTimer); bttTimer = null; }
          bttTimer = setTimeout(function(){
            els.backToTop.style.opacity = "0";
            els.backToTop.style.pointerEvents = "none";
            bttTimer = null;
          }, 2000);
        } else if (scrolled <= bttShowThreshold) {
          els.backToTop.style.opacity = "0";
          els.backToTop.style.pointerEvents = "none";
          if (bttTimer) { clearTimeout(bttTimer); bttTimer = null; }
        }
        bttLastY = scrolled;
      }
      // reveal-on-scroll
      document.querySelectorAll('.reveal').forEach(function(el){
        var r = el.getBoundingClientRect();
        if (r.top < window.innerHeight - 80) el.classList.add('revealed');
      });
      // scroll spy categories
      var headings = document.querySelectorAll('.cat-heading');
      var found = null;
      headings.forEach(function(h){
        if (h.offsetTop <= scrolled + 60) found = h;
      });
      if (found && els.chipWrap) {
        var cat = found.textContent;
        var chip = els.chipWrap.querySelector('[data-cat="' + escAttr(cat) + '"]');
        if (chip && chip !== document.querySelector('.chip.chip-active')) {
          // only set underline position, not full re-render
          var underline = els.chipWrap.querySelector('.chip-underline');
          var r = chip.getBoundingClientRect();
          var wr = els.chipWrap.getBoundingClientRect();
          underline.style.transform = 'translateX(' + (r.left - wr.left) + 'px)';
          underline.style.width = r.width + 'px';
          document.querySelectorAll('.chip').forEach(function(c){
            c.classList.remove('chip-active');
            c.setAttribute('aria-selected','false');
          });
          chip.classList.add('chip-active');
          chip.setAttribute('aria-selected','true');
        }
      }
      ticking = false;
    });
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  if (els.backToTop) {
    els.backToTop.addEventListener('click', function(){
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  // ---------- Footer ----------
  // Helper: build a tel: / https link from a config field, hidden when empty.
  function hrefIf(field, makeUrl) {
    if (!field) return null;
    return makeUrl(field);
  }

  // Social values may be handles or full http(s) URLs (API brand.social).
  function socialHref(value, makeUrl) {
    if (!value) return '';
    var raw = String(value).trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    return makeUrl(raw.replace(/^@/, ''));
  }

  // ---------- Footer icons (inline SVG, no icon fonts, no emoji, no requests) ----------
  // Real SVG path data read from npm packages installed in tools/node_modules:
  //   feather-icons: phone, send, map-pin, clock, instagram, facebook (stroke="currentColor")
  //   simple-icons: tiktok (fill="currentColor")
  // Each entry lists the inner SVG elements (path/line/circle/etc.) and whether it is filled.
  // Inline at width=20 height=20. Returns '' for unknown names so callers can skip gracefully.
  var ICON_DATA = {
    phone: { filled: false, els: ['<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path>'] },
    send: { filled: false, els: ['<line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>'] },
    'map-pin': { filled: false, els: ['<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle>'] },
    clock: { filled: false, els: ['<circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline>'] },
    instagram: { filled: false, els: ['<rect x="2" y="2" width="20" height="20" rx="5" ry="5"></rect><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"></path><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"></line>'] },
    facebook: { filled: false, els: ['<path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"></path>'] },
    tiktok: { filled: true, els: ['<path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"></path>'] }
  };

  function icon(name) {
    var entry = ICON_DATA[name];
    if (!entry) return '';
    var svgAttrs = 'viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"';
    if (entry.filled) {
      // fill="currentColor" attribute (per spec) plus inline style so it wins over
      // the footer-social svg rule that resets fill to none for stroke icons.
      svgAttrs += ' fill="currentColor" stroke="none" style="fill: currentColor"';
    } else {
      svgAttrs += ' fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
    }
    return '<svg ' + svgAttrs + '>' + entry.els.join('') + '</svg>';
  }

  function renderFooterBrand() {
    if (!els.footerName || !els.footerTagline) return;
    if (cfg.name) els.footerName.textContent = cfg.name;
    else els.footerName.textContent = '';
    if (cfg.tagline) els.footerTagline.textContent = cfg.tagline;
    else els.footerTagline.textContent = '';
    // Show logo image if it exists, else keep text wordmark (handled by renderLogo + CSS display:none on missing).
    var logoImg = document.querySelector('.footer-logo');
    if (logoImg) {
      logoImg.style.display = !!cfg.logo ? '' : 'none';
      if (cfg.logo) logoImg.src = 'logo.png';
    }
  }

  function renderFooterActions() {
    if (!els.footerActions) return;
    var btns = [];
    // Call
    if (cfg.phone) {
      btns.push('<a class="footer-btn" href="tel:' + escAttr(cfg.phone) + '" aria-label="Call ' + escAttr(cfg.phone) + '">' + icon('phone') + 'Call</a>');
    }
    // Telegram
    if (cfg.telegram) {
      var telegramUrl = socialHref(cfg.telegram, function(handle){ return 'https://t.me/' + handle; });
      if (telegramUrl) {
        btns.push('<a class="footer-btn" href="' + escAttr(telegramUrl) + '" target="_blank" rel="noopener" aria-label="Telegram">' + icon('send') + 'Telegram</a>');
      }
    }
    // Directions: only when mapQuery is explicitly set (no fallback to address).
    if (cfg.mapQuery) {
      var q = encodeURIComponent(cfg.mapQuery);
      btns.push('<a class="footer-btn" href="https://www.google.com/maps/search/?api=1&query=' + q + '" target="_blank" rel="noopener" aria-label="Directions">' + icon('map-pin') + 'Directions</a>');
    }
    els.footerActions.innerHTML = btns.join('');
  }

  // Convert "HH:MM" (24-hour) to "h:MM AM/PM" (12-hour, no leading zero on hour).
  // Example: "08:00" -> "8:00 AM", "22:00" -> "10:00 PM".
  function time12(hhmm) {
    if (!hhmm) return '';
    var parts = String(hhmm).split(':');
    var h = Number(parts[0]) || 0;
    var m = Number(parts[1]) || 0;
    var h12 = h % 12 || 12;
    var ampm = h < 12 ? 'AM' : 'PM';
    var min = String(m).padStart(2, '0');
    return h12 + ':' + min + ' ' + ampm;
  }

  function renderFooterAddressHours() {
    // Address line with map-pin icon. Hidden when empty.
    if (els.footerAddress) {
      if (cfg.address) {
        els.footerAddress.innerHTML = '<span class="footer-line"><span class="footer-line-icon">' + icon('map-pin') + '</span><span class="footer-line-text">' + escHtml(cfg.address) + '</span></span>';
        els.footerAddress.style.display = '';
      } else {
        els.footerAddress.textContent = '';
        els.footerAddress.style.display = 'none';
      }
    }
    // Hours line with clock icon. config.hours stays 24-hour; display is 12-hour AM/PM.
    // Hidden when empty.
    if (els.footerHours) {
      var html = '';
      if (cfg.hours && cfg.hours.length) {
        var lines = cfg.hours.filter(function(h){
          return h && h.days && h.open && h.close;
        }).map(function(h){
          return escHtml(h.days) + ' ' + time12(h.open) + ' \u2013 ' + time12(h.close);
        });
        if (lines.length) {
          html = '<span class="footer-line"><span class="footer-line-icon">' + icon('clock') + '</span><span class="footer-line-text">' + lines.join('; ') + '</span></span>';
          els.footerHours.innerHTML = html;
          els.footerHours.style.display = '';
          return;
        }
      }
      els.footerHours.textContent = '';
      els.footerHours.style.display = 'none';
    }
  }

  // From file:// only: ?testtime=HH:MM overrides the wall-clock time used for the
  // Open now/Closed badge (lets you test the badge at any time of day). Ignored online.
  function testTime() {
    if (location.protocol !== 'file:') return null;
    var m = String(location.search).match(/[?&]testtime=([^&]*)/);
    if (!m) return null;
    var tt = m[1];
    if (!/^[0-9]{2}:[0-9]{2}$/.test(tt)) return null;
    return tt;
  }

  // Return { dayName, timeStr } for a date in an IANA timezone, or null if unsupported.
  function timeZoneParts(timeZone, date) {
    if (!timeZone) return null;
    try {
      if (typeof Intl === 'undefined' || !Intl.DateTimeFormat) return null;
      var fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone,
        weekday: 'long',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      });
      var parts = fmt.formatToParts(date);
      var dayName = '';
      var hour = '';
      var minute = '';
      parts.forEach(function(p){
        if (p.type === 'weekday') dayName = p.value;
        else if (p.type === 'hour') hour = p.value;
        else if (p.type === 'minute') minute = p.value;
      });
      if (!dayName || hour === '' || minute === '') return null;
      var hh = parseInt(hour, 10);
      var mm = parseInt(minute, 10);
      if (!finiteNumber(hh) || !finiteNumber(mm)) return null;
      hh = hh % 24;
      return {
        dayName: dayName,
        timeStr: String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0')
      };
    } catch (e) {
      return null;
    }
  }

  // One timezone-aware path used by both static builds and API mode.
  // cfg.timezone is an IANA name (default Africa/Addis_Ababa).
  function zonedClock(timeZone, date) {
    var tz = timeZone ? String(timeZone) : DEFAULT_TIMEZONE;
    var parts = timeZoneParts(tz, date);
    if (!parts && tz !== DEFAULT_TIMEZONE) parts = timeZoneParts(DEFAULT_TIMEZONE, date);
    return parts;
  }

  function renderOpenBadge() {
    if (!els.footerOpenBadge || !cfg.hours || !cfg.hours.length) return;
    var tt = testTime();
    var now = new Date();
    var clock = zonedClock(cfg.timezone, now);
    if (!clock) return;
    var dayName = clock.dayName;
    var timeStr = tt ? String(tt) : clock.timeStr;
    var open = false;
    cfg.hours.forEach(function(h){
      if (!h || !h.days) return;
      var days = String(h.days).split(/[,/]\s*/).map(function(d){ return d.trim(); });
      if (days.indexOf(dayName) === -1 && days.indexOf('Daily') === -1 && days.indexOf('Every day') === -1) return;
      if (!h.open || !h.close) return;
      var inHours = h.open <= h.close
        ? (timeStr >= h.open && timeStr < h.close)
        : (timeStr >= h.open || timeStr < h.close);
      if (inHours) open = true;
    });
    els.footerOpenBadge.textContent = open ? 'Open now' : 'Closed';
    els.footerOpenBadge.className = 'footer-open-badge ' + (open ? 'open' : 'closed');
    els.footerOpenBadge.style.display = '';
  }

  function renderFooterDelivery() {
    if (!els.footerDelivery) return;
    if (cfg.deliveryNote) {
      els.footerDelivery.innerHTML = '<span class="footer-delivery-pill">' + escHtml(cfg.deliveryNote) + '</span>';
      els.footerDelivery.style.display = '';
    } else {
      els.footerDelivery.textContent = '';
      els.footerDelivery.style.display = 'none';
    }
  }

  function renderFooterSocial() {
    if (!els.footerSocial) return;
    var social = [];
    // Order: TikTok, Instagram, Facebook (per spec). Shown only if handle exists.
    // Telegram is intentionally omitted here: when cfg.telegram is set it already appears
    // as a Telegram action button, so we do not duplicate it as a social circle.
    if (cfg.tiktok) {
      var tiktokUrl = socialHref(cfg.tiktok, function(handle){ return 'https://tiktok.com/@' + handle; });
      if (tiktokUrl) social.push('<a href="' + escAttr(tiktokUrl) + '" target="_blank" rel="noopener" aria-label="TikTok">' + icon('tiktok') + '</a>');
    }
    if (cfg.instagram) {
      var instagramUrl = socialHref(cfg.instagram, function(handle){ return 'https://instagram.com/' + handle; });
      if (instagramUrl) social.push('<a href="' + escAttr(instagramUrl) + '" target="_blank" rel="noopener" aria-label="Instagram">' + icon('instagram') + '</a>');
    }
    if (cfg.facebook) {
      var facebookUrl = socialHref(cfg.facebook, function(handle){ return 'https://facebook.com/' + handle; });
      if (facebookUrl) social.push('<a href="' + escAttr(facebookUrl) + '" target="_blank" rel="noopener" aria-label="Facebook">' + icon('facebook') + '</a>');
    }
    els.footerSocial.innerHTML = social.join('');
    els.footerSocial.style.display = social.length ? '' : 'none';
  }

  // Credit link: "Menu by Synctect" only when client.json has credit: true (default false).
  function renderFooterCredit() {
    if (!els.footerCredit) return;
    if (cfg.credit === true) {
      els.footerCredit.textContent = 'Menu by Synctect';
      els.footerCredit.style.display = '';
    } else {
      els.footerCredit.textContent = '';
      els.footerCredit.style.display = 'none';
    }
  }

  // "Powered by Synctect" badge at the very bottom of the footer. Always shown.
  // "Synctect" is plain text unless cfg.creditUrl is a valid https:// URL, in which
  // case it becomes a link with a 44px tap area, visible focus ring and aria-label.
  function renderFooterPowered() {
    if (!els.footerPoweredName) return;
    var rawUrl = String(cfg.creditUrl || '');
    var valid = rawUrl.indexOf('https://') === 0;
    var url = valid ? rawUrl : '';
    var synctect;
    if (url) {
      synctect = '<a class="footer-powered-link" href="' + escAttr(url) + '" target="_blank" rel="noopener noreferrer" aria-label="Synctect website">Synctect</a>';
    } else {
      synctect = 'Synctect';
    }
    els.footerPoweredName.innerHTML = synctect;
  }

  function renderFooter() {
    renderFooterBrand();
    renderFooterActions();
    renderFooterAddressHours();
    renderOpenBadge();
    renderFooterDelivery();
    renderFooterSocial();
    renderFooterCredit();
    renderFooterPowered();
  }

  // ---------- Service worker reload guard ----------
  // When a new worker activates it posts CC_SW_RELOAD; reload once, then acknowledge
  // with CC_SW_RELOADED so the worker does not reload again on every visit.
  function swReloadGuard() {
    if (!('serviceWorker' in navigator)) return;
    if (sessionStorage.getItem('cc-sw-reloaded')) {
      sessionStorage.removeItem('cc-sw-reloaded');
      var controller = navigator.serviceWorker.controller;
      if (controller) controller.postMessage({ type: 'CC_SW_RELOADED' });
    }
    navigator.serviceWorker.addEventListener('message', function(event){
      if (event.data && event.data.type === 'CC_SW_RELOAD') {
        sessionStorage.setItem('cc-sw-reloaded', '1');
        location.reload();
      }
    });
  }

  // ---------- Escape helpers ----------
  function escHtml(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  function escAttr(s){ return String(s).replace(/"/g,'&quot;'); }

  // ---------- Header scroll effect ----------
  if (els.header) {
    window.addEventListener('scroll', function(){
      var scrolled = window.pageYOffset || document.documentElement.scrollTop;
      els.header.style.transform = scrolled > 0 ? 'translateY(0)' : 'translateY(0)';
      els.header.classList.toggle('scrolled', scrolled > 10);
    }, { passive: true });
  }

  // Logo vs wordmark: build.js sets config.logo only when logo.png exists.
  function renderLogo() {
    var hasLogo = !!cfg.logo;
    document.querySelectorAll('.logo-img').forEach(function(img){
      img.style.display = hasLogo ? '' : 'none';
      if (hasLogo) img.src = 'logo.png';
    });
    document.querySelectorAll('.logo-wordmark').forEach(function(w){
      w.style.display = hasLogo ? 'none' : '';
    });
  }

  // ---------- Init ----------
  if (els.menuOnlyNote) els.menuOnlyNote.textContent = ORDERING_OFF_COPY.note;
  initTheme();
  setBrandColors();

  if (!API_MODE) {
    // No meta tag: built-data path. Location configuration is unavailable here,
    // so a code parameter is never trusted just because the snapshot loaded.
    renderLogo();
    applyLocation(null, BUILT_SNAPSHOT && BUILT_SNAPSHOT.config);
    buildChips();
    renderAll();
    renderPicks();
    renderFooter();
    swReloadGuard();
    ROOT.classList.add('js-ready');
    return;
  }

  swReloadGuard();
  Promise.all([fetchApiConfig(), fetchApiMenu()]).then(function(results){
    var apiConfig = results[0];
    var apiMenu = results[1];
    var configured = null;
    if (apiConfig && apiConfig.locations && typeof apiConfig.locations === 'object') {
      configured = {
        tables: Array.isArray(apiConfig.locations.tables) ? apiConfig.locations.tables : [],
        rooms: Array.isArray(apiConfig.locations.rooms) ? apiConfig.locations.rooms : []
      };
    }
    data = resolveMenuData(apiMenu, BUILT_SNAPSHOT);
    cfg = (data && data.config) || {};
    applyLocation(configured, apiConfig);
    try {
      renderLogo();
      buildChips();
      renderAll();
      renderPicks();
      renderFooter();
    } finally {
      // mark ready
      ROOT.classList.add('js-ready');
    }
  });

})();

