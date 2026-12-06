(function () {
  "use strict";

  // -------------------------------------------------------------------
  // Constants
  // -------------------------------------------------------------------
  const MAX_MAPS_WAYPOINTS = 10; // Google Maps deep-link practical limit.
  const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const DAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const MONTH_LONG = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const WORKDAYS = 5; // day strip shows Mon–Fri of the selected day's week
  const PICKER_LIMIT = 50;
  const DRIVERS = ["Alex", "Justin", "Lisa", "Nigel"];
  const MAP_HOME = { center: [51.2802, 1.0789], zoom: 12 }; // Canterbury

  // -------------------------------------------------------------------
  // DOM refs
  // -------------------------------------------------------------------
  const els = {
    tabs: document.querySelectorAll(".tab"),
    roundsTab: document.getElementById("roundsTab"),
    dogsTab: document.getElementById("dogsTab"),

    prevDayBtn: document.getElementById("prevDayBtn"),
    nextDayBtn: document.getElementById("nextDayBtn"),
    dayChips: document.getElementById("dayChips"),
    addRoundBtn: document.getElementById("addRoundBtn"),
    roundCards: document.getElementById("roundCards"),

    dogsSearch: document.getElementById("dogsSearch"),
    showArchived: document.getElementById("showArchived"),
    addDogBtn: document.getElementById("addDogBtn"),
    dogsList: document.getElementById("dogsList"),

    contextMenu: document.getElementById("contextMenu"),
    roundOverlay: document.getElementById("roundOverlay"),
    roundSheet: document.getElementById("roundSheet"),
    detailOverlay: document.getElementById("detailOverlay"),
    detailSheet: document.getElementById("detailSheet"),
    addOverlay: document.getElementById("addOverlay"),
    addSheet: document.getElementById("addSheet"),
    toast: document.getElementById("toast"),
    settingsBtn: document.getElementById("settingsBtn"),
    settingsOverlay: document.getElementById("settingsOverlay"),
    settingsSheet: document.getElementById("settingsSheet"),

    map: document.getElementById("map"),
    placeBanner: document.getElementById("placeBanner"),
    placeBannerText: document.getElementById("placeBannerText"),
    placeCancelBtn: document.getElementById("placeCancelBtn"),
    mapMessage: document.getElementById("mapMessage"),
  };

  // -------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------
  const state = {
    dogs: [],
    runs: [],
    tab: "rounds",
    selectedDate: weekdayOnOrAfter(new Date()),
    expandedRunId: null,
    dogsSearch: "",
    showArchived: false,
    picker: { runId: null, query: "", open: false, activeIndex: 0 },
    placingDogId: null, // set while "Place on map" waits for a click
    settings: null, // { base, daycare, departures } from api/settings
    routes: {}, // runId → { key, status: 'loading'|'ok'|'error', data, error }
    optimise: {}, // runId → suggested order: { key, status, data, error }
  };

  // -------------------------------------------------------------------
  // Date helpers
  // -------------------------------------------------------------------
  function startOfDay(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function mondayOf(date) {
    const d = startOfDay(date);
    const day = d.getDay(); // 0 = Sunday
    d.setDate(d.getDate() + (day === 0 ? -6 : 1 - day));
    return d;
  }

  function isWeekend(date) {
    const day = date.getDay();
    return day === 0 || day === 6;
  }

  // Weekends aren't in the day strip, so Sat/Sun roll forward to Monday.
  function weekdayOnOrAfter(date) {
    const d = startOfDay(date);
    const day = d.getDay();
    if (day === 6) d.setDate(d.getDate() + 2);
    if (day === 0) d.setDate(d.getDate() + 1);
    return d;
  }

  function addDays(date, n) {
    const d = new Date(date);
    d.setDate(d.getDate() + n);
    return d;
  }

  function toISODate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function fromISODate(iso) {
    return new Date(`${iso}T00:00:00`);
  }

  // "Wed 2 Dec"
  function formatShortDate(date) {
    return `${DAY_SHORT[date.getDay()]} ${date.getDate()} ${MONTH_LONG[date.getMonth()].slice(0, 3)}`;
  }

  function formatDayTitle(date) {
    return `${DAY_LONG[date.getDay()]} ${date.getDate()} ${MONTH_LONG[date.getMonth()]}`;
  }

  // -------------------------------------------------------------------
  // API
  // -------------------------------------------------------------------
  async function request(url, options, fallbackMessage) {
    const res = await fetch(url, options);
    if (!res.ok && res.status !== 204) {
      let message = fallbackMessage || `Request failed (${res.status})`;
      try {
        const body = await res.json();
        if (body && body.error) message = body.error;
      } catch (_e) {
        /* ignore */
      }
      throw new Error(message);
    }
    return res.status === 204 ? null : res.json();
  }

  function jsonOptions(method, payload) {
    return {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    };
  }

  const api = {
    getDogs: () => request("api/dogs?includeArchived=true", undefined, "Failed to load dogs"),
    createDog: (payload) => request("api/dogs", jsonOptions("POST", payload)),
    planRoute: (payload) =>
      request("api/runs/route", jsonOptions("POST", payload), "Couldn't work out the route"),
    getSettings: () => request("api/settings", undefined, "Failed to load settings"),
    patchSettings: (payload) =>
      request("api/settings", jsonOptions("PATCH", payload), "Failed to save settings"),
    patchDog: (id, payload) =>
      request(`api/dogs/${encodeURIComponent(id)}`, jsonOptions("PATCH", payload)),
    addNote: (id, text) =>
      request(`api/dogs/${encodeURIComponent(id)}/notes`, jsonOptions("POST", { text })),
    uploadPhoto(id, file) {
      const formData = new FormData();
      formData.append("photo", file);
      return request(`api/dogs/${encodeURIComponent(id)}/photo`, { method: "POST", body: formData });
    },
    getRuns: () => request("api/runs", undefined, "Failed to load rounds"),
    createRun: (payload) => request("api/runs", jsonOptions("POST", payload)),
    patchRun: (id, payload) =>
      request(`api/runs/${encodeURIComponent(id)}`, jsonOptions("PATCH", payload)),
    putRunStops: (id, dogIds) =>
      request(`api/runs/${encodeURIComponent(id)}/stops`, jsonOptions("PUT", { dogIds })),
    deleteRun: (id) => request(`api/runs/${encodeURIComponent(id)}`, { method: "DELETE" }),
  };

  // -------------------------------------------------------------------
  // Utilities
  // -------------------------------------------------------------------
  function escapeHtml(str) {
    return String(str || "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[c]));
  }

  function formatDateTime(iso) {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch (_e) {
      return iso;
    }
  }

  function debounce(fn, delay) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delay);
    };
  }

  function dogById(id) {
    return state.dogs.find((d) => d.id === id);
  }

  function runById(id) {
    return state.runs.find((r) => r.id === id);
  }

  function matchesQuery(dog, q) {
    if (!q) return true;
    return (
      dog.name.toLowerCase().includes(q) ||
      dog.address.toLowerCase().includes(q) ||
      (dog.postcode || "").toLowerCase().includes(q)
    );
  }

  function byName(a, b) {
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? "" : "s"}`;
  }

  function toast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => {
      els.toast.hidden = true;
    }, 2400);
  }

  function fullAddress(dog) {
    return dog.postcode ? `${dog.address}, ${dog.postcode}` : dog.address;
  }

  function mapsDirLink(dog) {
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(fullAddress(dog))}`;
  }

  function mapsMultiStopLink(dogsInOrder) {
    const limited = dogsInOrder.slice(0, MAX_MAPS_WAYPOINTS);
    const destination = limited[limited.length - 1];
    const waypoints = limited.slice(0, -1);
    const params = new URLSearchParams({
      api: "1",
      destination: fullAddress(destination),
      travelmode: "driving",
    });
    if (waypoints.length) {
      params.set("waypoints", waypoints.map(fullAddress).join("|"));
    }
    return `https://www.google.com/maps/dir/?${params.toString()}`;
  }

  // Icons after a dog's name: male/female, then a key if we have a key for
  // the dog's house.
  function dogIconsHtml(dog) {
    return sexIconHtml(dog) + keyIconHtml(dog);
  }

  function sexIconHtml(dog) {
    const female = dog.sex === "F";
    const label = female ? "Female" : "Male";
    return `<svg class="icon sex-icon ${female ? "is-female" : "is-male"}" width="14" height="14" role="img" aria-label="${label}"><title>${label}</title><use href="#icon-${female ? "venus" : "mars"}" /></svg>`;
  }

  const SEX_OPTIONS = [["M", "Male"], ["F", "Female"]];
  const KIND_OPTIONS = [["collection", "Collection"], ["dropoff", "Drop-off"]];

  function kindHint(kind) {
    return kind === "dropoff" ? "Daycare → dogs → base" : "Base → dogs → daycare";
  }
  const SIZE_OPTIONS = [["S", "Small"], ["M", "Medium"], ["L", "Large"]];

  function sizeLabel(size) {
    const match = SIZE_OPTIONS.find(([value]) => value === size);
    return match ? match[1] : size;
  }

  // shadcn-style single-select toggle group, built on radio inputs.
  function toggleGroupHtml(name, ariaLabel, options, selected) {
    return `
      <div class="toggle-group" role="radiogroup" aria-label="${ariaLabel}">
        ${options
          .map(
            ([value, label]) => `
          <label class="toggle-group-item">
            <input type="radio" name="${name}" value="${value}"${selected === value ? " checked" : ""} />
            <span>${label}</span>
          </label>`
          )
          .join("")}
      </div>`;
  }

  function sexToggleHtml(name, sex) {
    return toggleGroupHtml(name, "Sex", SEX_OPTIONS, sex || "M");
  }

  function sizeToggleHtml(name, size) {
    return toggleGroupHtml(name, "Size", SIZE_OPTIONS, size || "M");
  }

  // Key icon = "we have a key for this dog's house".
  function keyIconHtml(dog) {
    if (!dog.hasKey) return "";
    return `<svg class="icon key-icon" width="14" height="14" role="img" aria-label="We have a key"><title>We have a key</title><use href="#icon-key" /></svg>`;
  }

  function dogAvatarHtml(dog, extraClass) {
    const cls = `dog-avatar${extraClass ? " " + extraClass : ""}`;
    if (dog.photoPath) {
      return `<img class="${cls}" src="${escapeHtml(dog.photoPath)}" alt="" />`;
    }
    const initial = (dog.name || "?").trim().charAt(0).toUpperCase();
    return `<div class="${cls}">${escapeHtml(initial)}</div>`;
  }

  // A round's title doubles as "driver + time", e.g. "Alex AM". The server
  // derives `color` (am / pm / neutral) from the standalone AM/PM word; the
  // card shows that as the time pill and the rest of the title as the name.
  function roundDisplay(run) {
    const time = run.color === "am" ? "AM" : run.color === "pm" ? "PM" : "";
    let name = run.title;
    if (time) {
      name = name.replace(/\b(am|pm)\b/gi, "").replace(/\s{2,}/g, " ").replace(/^[\s\-–·,]+|[\s\-–·,]+$/g, "");
    }
    return { time, name: name || run.title };
  }

  const TIME_ORDER = { am: 0, pm: 1, neutral: 2 };

  function runsForDate(iso) {
    return state.runs
      .filter((r) => r.date === iso)
      .sort(
        (a, b) =>
          (TIME_ORDER[a.color] ?? 2) - (TIME_ORDER[b.color] ?? 2) ||
          a.title.localeCompare(b.title)
      );
  }

  // -------------------------------------------------------------------
  // View state in the URL (?tab=dogs&date=2026-12-02&round=<id>) so a
  // reload, bookmark or shared link reopens the same view. Uses
  // replaceState so clicking around doesn't fill the back button history.
  // -------------------------------------------------------------------
  function restoreViewFromUrl() {
    const params = new URLSearchParams(location.search);
    const date = params.get("date");
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && !isNaN(fromISODate(date))) {
      state.selectedDate = fromISODate(date);
    }
    state.expandedRunId = params.get("round") || null;
    state.tab = params.get("tab") === "dogs" ? "dogs" : "rounds";
  }

  function syncUrl() {
    const params = new URLSearchParams();
    if (state.tab !== "rounds") params.set("tab", state.tab);
    const iso = toISODate(state.selectedDate);
    if (iso !== toISODate(new Date())) params.set("date", iso);
    if (state.expandedRunId) params.set("round", state.expandedRunId);
    const query = params.toString();
    const url = location.pathname + (query ? `?${query}` : "");
    if (url !== location.pathname + location.search) history.replaceState(null, "", url);
  }

  // -------------------------------------------------------------------
  // Tabs
  // -------------------------------------------------------------------
  function switchTab(tab) {
    state.tab = tab;
    syncUrl();
    els.tabs.forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    els.roundsTab.hidden = tab !== "rounds";
    els.dogsTab.hidden = tab !== "dogs";
    if (tab === "dogs") renderDogsList();
    else renderRoundsTab();
    renderMap();
  }

  // -------------------------------------------------------------------
  // Rounds tab: day strip + cards
  // -------------------------------------------------------------------
  function selectDate(date) {
    state.selectedDate = startOfDay(date);
    state.expandedRunId = null;
    closePicker();
    renderRoundsTab();
  }

  function renderRoundsTab() {
    renderDayStrip();
    renderRounds();
  }

  function renderDayStrip() {
    const selectedIso = toISODate(state.selectedDate);
    const datesWithRuns = new Set(state.runs.map((r) => r.date));
    let html = "";
    const monday = mondayOf(state.selectedDate);
    for (let offset = 0; offset < WORKDAYS; offset++) {
      const day = addDays(monday, offset);
      const iso = toISODate(day);
      const classes = ["day-chip"];
      if (iso === selectedIso) classes.push("is-selected");
      if (datesWithRuns.has(iso)) classes.push("has-rounds");
      html += `
        <button type="button" class="${classes.join(" ")}" data-date="${iso}"
          aria-label="${formatDayTitle(day)}"${iso === selectedIso ? ' aria-current="date"' : ""}>
          <span class="day-chip-name">${DAY_SHORT[day.getDay()]}</span>
          <span class="day-chip-num">${day.getDate()}</span>
        </button>`;
    }
    els.dayChips.innerHTML = html;
  }

  function renderRounds() {
    syncUrl();
    const runs = runsForDate(toISODate(state.selectedDate));
    els.roundCards.innerHTML = runs.map(roundCardHtml).join("");
    if (state.expandedRunId) {
      renderPickerMenu();
      const run = runById(state.expandedRunId);
      if (run) ensureRoute(run);
    }
    renderMap();
  }

  function roundCardHtml(run) {
    const { time, name } = roundDisplay(run);
    const expanded = run.id === state.expandedRunId;
    const dogs = run.dogIds.map(dogById).filter(Boolean);
    const header = `
      <button type="button" class="round-header" data-action="toggle-round" data-run-id="${run.id}" aria-expanded="${expanded}">
        ${time ? `<span class="time-pill">${time}</span>` : ""}
        <span class="round-driver">${escapeHtml(name)}</span>
        <span class="round-count">${plural(dogs.length, "dog")}</span>
        <img src="icons/${expanded ? "chevron-up" : "chevron-down"}.svg" width="20" height="20" alt="" />
      </button>`;

    if (!expanded) {
      const summary = dogs.length
        ? dogs.map((d) => `<span class="inline-name">${escapeHtml(d.name)}${dogIconsHtml(d)}</span>`).join(" · ")
        : "No dogs yet";
      return `
        <article class="round-card" data-run-id="${run.id}">
          ${header}
          <p class="round-dogs">${summary}</p>
        </article>`;
    }

    const stops = dogs
      .map(
        (dog, index) => `
        <li class="dog-row" data-dog-id="${dog.id}">
          <span class="marker-badge">${index + 1}</span>
          <button type="button" class="dog-main" data-action="open-detail" data-dog-id="${dog.id}">
            <div class="dog-name">${escapeHtml(dog.name)}${dogIconsHtml(dog)}${hasLocation(dog) ? "" : `<span class="no-pin">Not on map</span>`}</div>
            <div class="dog-address">${escapeHtml(fullAddress(dog))}</div>
          </button>
          <button type="button" class="row-icon-btn" data-action="remove-stop" data-dog-id="${dog.id}" aria-label="Remove ${escapeHtml(dog.name)} from round">
            <img src="icons/trash.svg" width="20" height="20" alt="" />
          </button>
          <button type="button" class="row-icon-btn drag-handle" data-dog-id="${dog.id}" aria-label="Reorder ${escapeHtml(dog.name)} (drag, or use arrow keys)">
            <img src="icons/drag-handle.svg" width="20" height="20" alt="" />
          </button>
        </li>`
      )
      .join("");

    return `
      <article class="round-card is-expanded" data-run-id="${run.id}">
        ${header}
        <div class="round-body">
          ${dogs.length ? routeSummaryHtml(run) : ""}
          <div class="dog-picker">
            <label class="search-field">
              <img src="icons/search.svg" width="18" height="18" alt="" />
              <input type="text" class="dog-picker-input" placeholder="Add a dog…" autocomplete="off"
                role="combobox" aria-expanded="${state.picker.open}" aria-controls="pickerMenu"
                value="${escapeHtml(state.picker.query)}" />
              <button type="button" class="dog-picker-toggle" data-action="toggle-picker" aria-label="Show dogs" tabindex="-1">
                <img src="icons/chevron-down.svg" width="20" height="20" alt="" />
              </button>
            </label>
            <ul id="pickerMenu" class="dog-picker-menu" role="listbox" hidden></ul>
          </div>
          ${dogs.length ? `<ol class="dog-list stop-list">${stops}</ol>` : ""}
          <div class="round-footer">
            ${dogs.length ? `<a class="text-btn" href="${mapsMultiStopLink(dogs)}" target="_blank" rel="noopener">Directions</a>` : ""}
            <button type="button" class="text-btn" data-action="edit-round" data-run-id="${run.id}">Edit</button>
            <button type="button" class="text-btn danger" data-action="delete-round" data-run-id="${run.id}">Delete</button>
          </div>
        </div>
      </article>`;
  }

  function toggleRound(runId) {
    state.expandedRunId = state.expandedRunId === runId ? null : runId;
    closePicker();
    renderRounds();
  }

  async function saveRunStops(run) {
    try {
      const updated = await api.putRunStops(run.id, run.dogIds);
      Object.assign(run, updated);
    } catch (err) {
      toast(err.message || "Failed to save round");
    }
  }

  function removeStop(runId, dogId) {
    const run = runById(runId);
    if (!run) return;
    const dog = dogById(dogId);
    run.dogIds = run.dogIds.filter((id) => id !== dogId);
    renderRounds();
    saveRunStops(run);
    toast(`${dog ? dog.name : "Dog"} removed from round`);
  }

  function moveStop(runId, fromIndex, toIndex) {
    const run = runById(runId);
    if (!run || fromIndex === toIndex) return;
    if (toIndex < 0 || toIndex >= run.dogIds.length) return;
    const [moved] = run.dogIds.splice(fromIndex, 1);
    run.dogIds.splice(toIndex, 0, moved);
    renderRounds();
    saveRunStops(run);
    return moved;
  }

  async function deleteRound(runId) {
    const run = runById(runId);
    if (!run) return;
    if (!confirm(`Delete "${run.title}"? This can't be undone.`)) return;
    try {
      await api.deleteRun(run.id);
      state.runs = state.runs.filter((r) => r.id !== run.id);
      if (state.expandedRunId === run.id) state.expandedRunId = null;
      renderRoundsTab();
      toast("Round deleted");
    } catch (err) {
      toast(err.message || "Failed to delete round");
    }
  }

  // -------------------------------------------------------------------
  // "Add a dog…" combobox inside the expanded round
  // -------------------------------------------------------------------
  function pickerCandidates() {
    const run = runById(state.expandedRunId);
    if (!run) return [];
    const q = state.picker.query.trim().toLowerCase();
    return state.dogs
      .filter((d) => !d.archived && !run.dogIds.includes(d.id) && matchesQuery(d, q))
      .sort(byName)
      .slice(0, PICKER_LIMIT);
  }

  function pickerInput() {
    return els.roundCards.querySelector(".dog-picker-input");
  }

  function renderPickerMenu() {
    const menu = els.roundCards.querySelector(".dog-picker-menu");
    const input = pickerInput();
    if (!menu || !input) return;
    input.setAttribute("aria-expanded", String(state.picker.open));
    if (!state.picker.open) {
      menu.hidden = true;
      menu.innerHTML = "";
      return;
    }
    const dogs = pickerCandidates();
    state.picker.activeIndex = Math.min(state.picker.activeIndex, Math.max(dogs.length - 1, 0));
    menu.innerHTML = dogs.length
      ? dogs
          .map(
            (dog, i) => `
          <li role="option" aria-selected="${i === state.picker.activeIndex}">
            <button type="button" class="dog-picker-option${i === state.picker.activeIndex ? " is-active" : ""}"
              data-action="pick-dog" data-dog-id="${dog.id}" tabindex="-1">
              <div class="opt-name">${escapeHtml(dog.name)}${dogIconsHtml(dog)}</div>
              <div class="opt-address">${escapeHtml(fullAddress(dog))}</div>
            </button>
          </li>`
          )
          .join("")
      : `<li class="dog-picker-empty">No matching dogs.</li>`;
    menu.hidden = false;
    const active = menu.querySelector(".is-active");
    if (active) active.scrollIntoView({ block: "nearest" });
  }

  function openPicker() {
    state.picker.open = true;
    renderPickerMenu();
  }

  function closePicker() {
    state.picker.open = false;
    state.picker.query = "";
    state.picker.activeIndex = 0;
    renderPickerMenu();
  }

  function pickDog(dogId) {
    const run = runById(state.expandedRunId);
    const dog = dogById(dogId);
    if (!run || !dog || run.dogIds.includes(dogId)) return;
    run.dogIds.push(dogId);
    state.picker.query = "";
    state.picker.activeIndex = 0;
    state.picker.open = false;
    renderRounds();
    saveRunStops(run);
    const input = pickerInput();
    if (input) {
      state.picker.suppressFocusOpen = true;
      input.focus();
      state.picker.suppressFocusOpen = false;
    }
    toast(`${dog.name} added`);
  }

  function onPickerKeydown(e) {
    const dogs = pickerCandidates();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!state.picker.open) return openPicker();
      state.picker.activeIndex = Math.min(state.picker.activeIndex + 1, dogs.length - 1);
      renderPickerMenu();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      state.picker.activeIndex = Math.max(state.picker.activeIndex - 1, 0);
      renderPickerMenu();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const dog = dogs[state.picker.activeIndex];
      if (state.picker.open && dog) pickDog(dog.id);
    } else if (e.key === "Escape") {
      closePicker();
      e.target.value = "";
    }
  }

  // -------------------------------------------------------------------
  // Drag to reorder stops (pointer events: works for mouse and touch)
  // -------------------------------------------------------------------
  function startDrag(e, handle) {
    const row = handle.closest(".dog-row");
    const list = handle.closest(".stop-list");
    const card = handle.closest(".round-card");
    if (!row || !list || !card) return;
    e.preventDefault();

    const rows = Array.from(list.children);
    const fromIndex = rows.indexOf(row);
    let toIndex = fromIndex;
    row.classList.add("is-dragging");
    handle.setPointerCapture(e.pointerId);

    function clearMarkers() {
      rows.forEach((r) => r.classList.remove("drop-before", "drop-after"));
    }

    function onMove(ev) {
      clearMarkers();
      let target = rows.length - 1;
      for (let i = 0; i < rows.length; i++) {
        const rect = rows[i].getBoundingClientRect();
        if (ev.clientY < rect.top + rect.height / 2) {
          target = i;
          break;
        }
      }
      const lastRect = rows[rows.length - 1].getBoundingClientRect();
      const pastEnd = ev.clientY >= lastRect.top + lastRect.height / 2;
      // toIndex is the final position after removing the dragged row.
      if (pastEnd) {
        toIndex = rows.length - 1;
        if (rows[rows.length - 1] !== row) rows[rows.length - 1].classList.add("drop-after");
      } else {
        toIndex = target > fromIndex ? target - 1 : target;
        if (rows[target] !== row && rows[target - 1] !== row) rows[target].classList.add("drop-before");
      }
    }

    function onEnd() {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      row.classList.remove("is-dragging");
      clearMarkers();
      moveStop(card.dataset.runId, fromIndex, toIndex);
    }

    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
  }

  function onHandleKeydown(e, handle) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const card = handle.closest(".round-card");
    const run = card && runById(card.dataset.runId);
    if (!run) return;
    const dogId = handle.dataset.dogId;
    const from = run.dogIds.indexOf(dogId);
    const moved = moveStop(run.id, from, from + (e.key === "ArrowUp" ? -1 : 1));
    if (moved) {
      const again = els.roundCards.querySelector(`.drag-handle[data-dog-id="${dogId}"]`);
      if (again) again.focus();
    }
  }

  // -------------------------------------------------------------------
  // Dogs tab
  // -------------------------------------------------------------------
  function renderDogsList() {
    const q = state.dogsSearch.trim().toLowerCase();
    const dogs = state.dogs
      .filter((d) => state.showArchived || !d.archived)
      .filter((d) => matchesQuery(d, q))
      .sort(byName);

    renderMap();
    if (dogs.length === 0) {
      els.dogsList.innerHTML = `<li class="empty-state">No dogs match your search.</li>`;
      return;
    }
    els.dogsList.innerHTML = dogs
      .map((dog) => {
        const keysafe = dog.keysafe
          ? `<span class="keysafe-chip" title="Keysafe code">${escapeHtml(dog.keysafe)}</span>`
          : "";
        return `
          <li class="dog-row${dog.archived ? " archived" : ""}" data-dog-id="${dog.id}">
            ${dogAvatarHtml(dog)}
            <button type="button" class="dog-main" data-action="open-detail" data-dog-id="${dog.id}">
              <div class="dog-name">
                ${escapeHtml(dog.name)}${dogIconsHtml(dog)}
                <span class="size-badge" data-tooltip="${escapeHtml(sizeLabel(dog.size))}"><span aria-hidden="true">${escapeHtml(dog.size)}</span><span class="sr-only">Size: ${escapeHtml(sizeLabel(dog.size))}</span></span>
              </div>
              <div class="dog-address">${escapeHtml(fullAddress(dog))}</div>
            </button>
            ${keysafe}
            <button type="button" class="kebab-btn" data-action="kebab-dog" data-dog-id="${dog.id}" aria-label="More options">⋮</button>
          </li>`;
      })
      .join("");
  }

  async function archiveDog(dogId, archived) {
    try {
      const updated = await api.patchDog(dogId, { archived });
      const idx = state.dogs.findIndex((d) => d.id === dogId);
      if (idx !== -1) state.dogs[idx] = { ...state.dogs[idx], ...updated };
      renderDogsList();
      renderRounds();
      toast(archived ? "Dog archived" : "Dog restored");
    } catch (err) {
      toast(err.message || "Something went wrong");
    }
  }

  // -------------------------------------------------------------------
  // Context menu
  // -------------------------------------------------------------------
  function openContextMenu(anchorEl, items) {
    const menu = els.contextMenu;
    menu.innerHTML = items
      .map(
        (item, i) =>
          `<button type="button" data-menu-index="${i}" class="${item.danger ? "danger" : ""}">${escapeHtml(item.label)}</button>`
      )
      .join("");
    menu.hidden = false;

    const rect = anchorEl.getBoundingClientRect();
    const menuWidth = 180;
    const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${rect.bottom + 6}px`;

    requestAnimationFrame(() => {
      const menuRect = menu.getBoundingClientRect();
      if (menuRect.bottom > window.innerHeight - 8) {
        menu.style.top = `${rect.top - menuRect.height - 6}px`;
      }
    });

    menu.onclick = (e) => {
      const btn = e.target.closest("button[data-menu-index]");
      if (!btn) return;
      const item = items[Number(btn.dataset.menuIndex)];
      closeContextMenu();
      if (item && item.onSelect) item.onSelect();
    };
  }

  function closeContextMenu() {
    els.contextMenu.hidden = true;
    els.contextMenu.innerHTML = "";
    els.contextMenu.onclick = null;
  }

  function kebabItemsForDog(dog) {
    const items = [{ label: "View details", onSelect: () => openDetailSheet(dog.id) }];
    if (!dog.archived) {
      items.push({ label: "Archive dog", danger: true, onSelect: () => archiveDog(dog.id, true) });
    } else {
      items.push({ label: "Restore dog", onSelect: () => archiveDog(dog.id, false) });
    }
    return items;
  }

  // -------------------------------------------------------------------
  // Round sheet (new + edit)
  // -------------------------------------------------------------------
  function openRoundSheet(runId) {
    const run = runId ? runById(runId) : null;
    const date = run ? run.date : toISODate(weekdayOnOrAfter(state.selectedDate));
    // Existing rounds may have a free-text name from before the driver list
    // (e.g. "Justin + Nigel"); keep it as an option so editing doesn't lose it.
    const current = run ? roundDisplay(run) : { name: "", time: "AM" };
    const drivers = DRIVERS.slice();
    if (current.name && !drivers.includes(current.name)) drivers.push(current.name);
    const time = run ? current.time : "AM";

    els.roundSheet.innerHTML = `
      <div class="sheet-header">
        <h2 class="sheet-title">${run ? "Edit round" : "New round"}</h2>
        <button type="button" class="sheet-close" data-action="close" aria-label="Close">✕</button>
      </div>
      <form id="roundForm">
        <div class="field-group">
          <label class="field-label" for="roundDriver">Driver</label>
          <div class="select">
            <select class="field-select" id="roundDriver" required>
              <option value="" disabled${current.name ? "" : " selected"}>Select a driver</option>
              ${drivers
                .map(
                  (d) =>
                    `<option value="${escapeHtml(d)}"${d === current.name ? " selected" : ""}>${escapeHtml(d)}</option>`
                )
                .join("")}
            </select>
            <img src="icons/chevron-down.svg" width="20" height="20" alt="" />
          </div>
        </div>
        <div class="field-row">
        <div class="field-group field-grow">
          <label class="field-label" for="roundDateBtn">Date</label>
          <div class="date-field">
            <button type="button" class="field-input date-field-btn" id="roundDateBtn">
              <span id="roundDateText">${formatShortDate(fromISODate(date))}</span>
            </button>
            <input class="date-field-native" id="roundDate" type="date" value="${date}" required tabindex="-1" aria-hidden="true" />
          </div>
        </div>
        <div class="field-group">
          <span class="field-label" id="roundTimeLabel">Time</span>
          <div class="toggle-group" role="radiogroup" aria-labelledby="roundTimeLabel">
            ${["AM", "PM"]
              .map(
                (t) => `
              <label class="toggle-group-item">
                <input type="radio" name="roundTime" value="${t}"${t === time ? " checked" : ""} />
                <span>${t}</span>
              </label>`
              )
              .join("")}
          </div>
        </div>
        </div>
        <div class="field-group">
          <span class="field-label" id="roundKindLabel">Type</span>
          ${toggleGroupHtml("roundKind", "Round type", KIND_OPTIONS, run ? run.kind : (time === "PM" ? "dropoff" : "collection"))}
          <p class="field-hint" id="roundKindHint">${kindHint(run ? run.kind : (time === "PM" ? "dropoff" : "collection"))}</p>
        </div>
        <div class="sheet-actions">
          <button type="submit" class="btn-primary">${run ? "Save" : "Create round"}</button>
        </div>
      </form>
    `;

    els.roundSheet.querySelector("[data-action='close']").addEventListener("click", closeRoundSheet);
    // AM usually means collection and PM drop-off; picking a time sets the
    // type to match, and the type can still be changed afterwards.
    const setKind = (kind) => {
      const input = els.roundSheet.querySelector(`input[name='roundKind'][value='${kind}']`);
      if (input) input.checked = true;
      els.roundSheet.querySelector("#roundKindHint").textContent = kindHint(kind);
    };
    els.roundSheet.querySelectorAll("input[name='roundTime']").forEach((input) =>
      input.addEventListener("change", () => setKind(input.value === "PM" ? "dropoff" : "collection"))
    );
    els.roundSheet.querySelectorAll("input[name='roundKind']").forEach((input) =>
      input.addEventListener("change", () => setKind(input.value))
    );
    const dateInput = els.roundSheet.querySelector("#roundDate");
    els.roundSheet.querySelector("#roundDateBtn").addEventListener("click", () => {
      if (dateInput.showPicker) dateInput.showPicker();
      else dateInput.focus();
    });
    // Rounds are weekday-only. The native picker can't grey out weekends,
    // so a weekend pick is rejected and the last valid date restored.
    let lastValidDate = dateInput.value;
    dateInput.addEventListener("change", () => {
      if (!dateInput.value) {
        dateInput.value = lastValidDate;
        return;
      }
      if (isWeekend(fromISODate(dateInput.value)) && dateInput.value !== (run && run.date)) {
        toast("Rounds can only be on weekdays");
        dateInput.value = lastValidDate;
        return;
      }
      lastValidDate = dateInput.value;
      els.roundSheet.querySelector("#roundDateText").textContent = formatShortDate(fromISODate(dateInput.value));
    });
    els.roundSheet.querySelector("#roundForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const driver = els.roundSheet.querySelector("#roundDriver").value;
      const checked = els.roundSheet.querySelector("input[name='roundTime']:checked");
      const newDate = els.roundSheet.querySelector("#roundDate").value;
      if (!driver || !newDate) {
        toast("Driver and date are required");
        return;
      }
      // An existing weekend round (from before this rule) may keep its date.
      if (isWeekend(fromISODate(newDate)) && newDate !== (run && run.date)) {
        toast("Rounds can only be on weekdays");
        return;
      }
      // The server derives the AM/PM colour from the title, so the title
      // stays "<driver> <time>".
      const newTitle = checked ? `${driver} ${checked.value}` : driver;
      const kind = els.roundSheet.querySelector("input[name='roundKind']:checked").value;
      try {
        let saved;
        if (run) {
          saved = await api.patchRun(run.id, { title: newTitle, date: newDate, kind });
          Object.assign(run, saved);
        } else {
          saved = await api.createRun({ title: newTitle, date: newDate, kind });
          state.runs.push(saved);
        }
        closeRoundSheet();
        state.selectedDate = fromISODate(saved.date);
        state.expandedRunId = saved.id;
        closePicker();
        renderRoundsTab();
        if (!run) pickerInput()?.focus();
        toast(run ? "Round saved" : "Round created — add some dogs");
      } catch (err) {
        toast(err.message || "Failed to save round");
      }
    });

    els.roundOverlay.hidden = false;
    els.roundSheet.querySelector("#roundDriver").focus();
  }

  function closeRoundSheet() {
    els.roundOverlay.hidden = true;
    els.roundSheet.innerHTML = "";
  }

  // -------------------------------------------------------------------
  // Dog detail sheet
  // -------------------------------------------------------------------
  function openDetailSheet(dogId) {
    const dog = dogById(dogId);
    if (!dog) return;
    renderDetailSheet(dog);
    els.detailOverlay.hidden = false;
  }

  function closeDetailSheet() {
    els.detailOverlay.hidden = true;
    els.detailSheet.innerHTML = "";
  }

  function replaceDog(updated) {
    const idx = state.dogs.findIndex((d) => d.id === updated.id);
    if (idx !== -1) state.dogs[idx] = { ...state.dogs[idx], ...updated };
    return state.dogs[idx];
  }

  function renderDetailSheet(dog) {
    // Keep the scroll position when re-rendering (e.g. after adding a note).
    const previousBody = els.detailSheet.querySelector(".sheet-body");
    const scrollTop = previousBody ? previousBody.scrollTop : 0;

    // Pinned layout: header and footer stay put, only the body scrolls.
    els.detailSheet.classList.add("sheet--pinned");
    els.detailSheet.innerHTML = `
      <div class="sheet-header">
        <h2 class="sheet-title">${escapeHtml(dog.name)}${dogIconsHtml(dog)}</h2>
        <button type="button" class="sheet-close" data-action="close" aria-label="Close">✕</button>
      </div>

      <div class="sheet-body">
      <div class="photo-upload">
        ${dogAvatarHtml(dog, "photo-preview")}
        <div>
          <label class="label-btn" for="photoInput">Change photo</label>
          <input type="file" id="photoInput" accept="image/*" hidden />
        </div>
      </div>

      <div class="field-group">
        <span class="field-label">Sex</span>
        ${sexToggleHtml("fieldSex", dog.sex)}
      </div>
      <div class="field-group">
        <span class="field-label">Size</span>
        ${sizeToggleHtml("fieldSize", dog.size)}
      </div>
      <div class="field-group">
        <label class="field-label" for="fieldAddress">Address</label>
        <input class="field-input" id="fieldAddress" value="${escapeHtml(dog.address)}" />
        <div style="margin-top:6px;"><a class="link" href="${mapsDirLink(dog)}" target="_blank" rel="noopener">Directions</a></div>
      </div>
      <div class="field-group">
        <label class="field-label" for="fieldPostcode">Postcode</label>
        <input class="field-input mono" id="fieldPostcode" value="${escapeHtml(dog.postcode)}" />
      </div>
      <div class="field-group">
        <span class="field-label">Map location</span>
        <div class="location-row">
          <span id="locationStatus">${locationStatusText(dog)}</span>
          <button type="button" class="btn-secondary" id="placeOnMapBtn">${hasLocation(dog) ? "Move pin" : "Place on map"}</button>
        </div>
      </div>
      <div class="field-group">
        <label class="field-label" for="fieldKeysafe">Keysafe code</label>
        <input class="field-input mono" id="fieldKeysafe" value="${escapeHtml(dog.keysafe)}" placeholder="e.g. 1234" />
        <label class="check-row"><input type="checkbox" id="fieldHasKey"${dog.hasKey ? " checked" : ""} /> We have a key for this house</label>
      </div>
      <div class="field-group">
        <label class="field-label" for="fieldInstructions">Instructions</label>
        <textarea class="field-textarea" id="fieldInstructions" placeholder="Any special instructions…">${escapeHtml(dog.instructions)}</textarea>
      </div>
      <div class="field-group">
        <label class="field-label" for="fieldPhone">Phone</label>
        <input class="field-input" id="fieldPhone" value="${escapeHtml(dog.phone)}" placeholder="Owner phone" />
        ${dog.phone ? `<div style="margin-top:6px;"><a class="link" href="tel:${escapeHtml(dog.phone)}">Call ${escapeHtml(dog.phone)}</a></div>` : ""}
      </div>

      <div class="field-group">
        <span class="field-label">Notes</span>
        <div class="notes-log">
          ${
            dog.notes && dog.notes.length
              ? dog.notes
                  .map(
                    (n) => `
                <div class="note-item">
                  <div>${escapeHtml(n.text)}</div>
                  <div class="note-meta">${formatDateTime(n.createdAt)}</div>
                </div>`
                  )
                  .join("")
              : `<div class="hint-text">No notes yet.</div>`
          }
        </div>
        <textarea class="field-textarea" id="newNoteText" placeholder="Add a note…"></textarea>
        <button type="button" class="btn-secondary full" id="addNoteBtn">Add note</button>
      </div>
      </div>

      <div class="sheet-actions">
        <button type="button" class="btn-secondary" id="archiveBtn">
          ${dog.archived ? "Restore dog" : "Archive dog"}
        </button>
        <button type="button" class="btn-primary" id="saveFieldsBtn">Save</button>
      </div>
    `;
    els.detailSheet.querySelector(".sheet-body").scrollTop = scrollTop;

    els.detailSheet.querySelector("#photoInput").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const { photoPath } = await api.uploadPhoto(dog.id, file);
        const updated = replaceDog({ id: dog.id, photoPath });
        renderDetailSheet(updated);
        renderDogsList();
        toast("Photo updated");
      } catch (err) {
        toast(err.message || "Photo upload failed");
      }
    });

    els.detailSheet.querySelector("#addNoteBtn").addEventListener("click", async () => {
      const textarea = els.detailSheet.querySelector("#newNoteText");
      const text = textarea.value.trim();
      if (!text) return;
      try {
        const note = await api.addNote(dog.id, text);
        dog.notes = [note, ...(dog.notes || [])];
        renderDetailSheet(dog);
        toast("Note added");
      } catch (err) {
        toast(err.message || "Failed to add note");
      }
    });

    els.detailSheet.querySelector("#saveFieldsBtn").addEventListener("click", async () => {
      const payload = {
        address: els.detailSheet.querySelector("#fieldAddress").value.trim(),
        postcode: els.detailSheet.querySelector("#fieldPostcode").value.trim(),
        keysafe: els.detailSheet.querySelector("#fieldKeysafe").value.trim(),
        hasKey: els.detailSheet.querySelector("#fieldHasKey").checked,
        sex: els.detailSheet.querySelector("input[name='fieldSex']:checked").value,
        size: els.detailSheet.querySelector("input[name='fieldSize']:checked").value,
        instructions: els.detailSheet.querySelector("#fieldInstructions").value.trim(),
        phone: els.detailSheet.querySelector("#fieldPhone").value.trim(),
      };
      try {
        const updated = await api.patchDog(dog.id, payload);
        replaceDog(updated);
        renderDogsList();
        renderRounds();
        closeDetailSheet();
        toast(`${updated.name} saved`);
      } catch (err) {
        toast(err.message || "Failed to save");
      }
    });

    els.detailSheet.querySelector("#placeOnMapBtn").addEventListener("click", () => startPlacing(dog.id));

    els.detailSheet.querySelector("#archiveBtn").addEventListener("click", async () => {
      await archiveDog(dog.id, !dog.archived);
      closeDetailSheet();
    });

    els.detailSheet.querySelector("[data-action='close']").addEventListener("click", closeDetailSheet);
  }

  // -------------------------------------------------------------------
  // Add dog sheet
  // -------------------------------------------------------------------
  function openAddSheet() {
    els.addSheet.innerHTML = `
      <div class="sheet-header">
        <h2 class="sheet-title">Add dog</h2>
        <button type="button" class="sheet-close" data-action="close" aria-label="Close">✕</button>
      </div>
      <form id="addDogForm">
        <div class="field-group">
          <label class="field-label" for="newName">Name *</label>
          <input class="field-input" id="newName" required />
        </div>
        <div class="field-group">
          <span class="field-label">Size</span>
          ${sizeToggleHtml("newSize", "M")}
        </div>
        <div class="field-group">
          <span class="field-label">Sex</span>
          ${sexToggleHtml("newSex", "M")}
        </div>
        <div class="field-group">
          <label class="field-label" for="newAddress">Address *</label>
          <input class="field-input" id="newAddress" required />
        </div>
        <div class="field-group">
          <label class="field-label" for="newPostcode">Postcode</label>
          <input class="field-input mono" id="newPostcode" />
        </div>
        <div class="field-group">
          <label class="field-label" for="newKeysafe">Keysafe code</label>
          <input class="field-input mono" id="newKeysafe" />
          <label class="check-row"><input type="checkbox" id="newHasKey" /> We have a key for this house</label>
        </div>
        <div class="field-group">
          <label class="field-label" for="newInstructions">Instructions</label>
          <textarea class="field-textarea" id="newInstructions"></textarea>
        </div>
        <div class="field-group">
          <label class="field-label" for="newPhone">Phone</label>
          <input class="field-input" id="newPhone" />
        </div>
        <div class="sheet-actions">
          <button type="submit" class="btn-primary">Add dog</button>
        </div>
      </form>
    `;

    els.addSheet.querySelector("[data-action='close']").addEventListener("click", closeAddSheet);
    els.addSheet.querySelector("#addDogForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const value = (id) => els.addSheet.querySelector(id).value.trim();
      const payload = {
        name: value("#newName"),
        size: els.addSheet.querySelector("input[name='newSize']:checked").value,
        address: value("#newAddress"),
        postcode: value("#newPostcode"),
        keysafe: value("#newKeysafe"),
        hasKey: els.addSheet.querySelector("#newHasKey").checked,
        sex: els.addSheet.querySelector("input[name='newSex']:checked").value,
        instructions: value("#newInstructions"),
        phone: value("#newPhone"),
      };
      if (!payload.name || !payload.address) {
        toast("Name and address are required");
        return;
      }
      try {
        const dog = await api.createDog(payload);
        state.dogs.push(dog);
        closeAddSheet();
        renderDogsList();
        toast(`${dog.name} added`);
      } catch (err) {
        toast(err.message || "Failed to add dog");
      }
    });

    els.addOverlay.hidden = false;
    els.addSheet.querySelector("#newName").focus();
  }

  function closeAddSheet() {
    els.addOverlay.hidden = true;
    els.addSheet.innerHTML = "";
  }



  // -------------------------------------------------------------------
  // Route for the open round: driving route in the current stop order
  // (Google Routes via api/runs/route), with total time and distance.
  // Re-planned whenever anything it depends on changes: stops, their
  // order, pins, the run's type/date, or base/daycare.
  // -------------------------------------------------------------------
  function routeKeyFor(run) {
    const s = state.settings || {};
    const at = (p) => (p && hasLocation(p) ? [p.lat, p.lng] : null);
    return JSON.stringify([
      run.kind, run.date,
      run.dogIds.map((id) => [id, at(dogById(id))]),
      at(s.base), at(s.daycare), s.departures,
    ]);
  }

  const routeTimers = {};
  function ensureRoute(run) {
    if (!run.dogIds.length) return;
    const key = routeKeyFor(run);
    const current = state.routes[run.id];
    if (current && current.key === key) return;
    state.routes[run.id] = { key, status: "loading", data: current && current.data };
    updateRouteSummary(run);
    clearTimeout(routeTimers[run.id]);
    // Short pause so a burst of edits (dragging, adding several dogs) only
    // plans once.
    routeTimers[run.id] = setTimeout(async () => {
      try {
        const data = await api.planRoute({ kind: run.kind, date: run.date, dogIds: run.dogIds });
        if (state.routes[run.id] && state.routes[run.id].key !== key) return; // superseded
        state.routes[run.id] = { key, status: "ok", data };
      } catch (err) {
        if (state.routes[run.id] && state.routes[run.id].key !== key) return;
        state.routes[run.id] = { key, status: "error", error: err.message || "Couldn't work out the route" };
      }
      updateRouteSummary(run);
      renderMap();
    }, 400);
  }

  function formatDuration(totalSeconds) {
    const mins = Math.max(1, Math.round(totalSeconds / 60));
    if (mins < 60) return `${mins} min`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h} hr ${m} min` : `${h} hr`;
  }

  function formatMiles(metres) {
    const miles = metres / 1609.344;
    return `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi`;
  }

  function routeSummaryInner(run) {
    const route = state.routes[run.id];
    if (!route || (route.status === "loading" && !route.data)) {
      return `<div class="route-summary-main is-muted">Working out the route…</div>`;
    }
    if (route.status === "error") {
      return `<div class="route-summary-main is-error">${escapeHtml(route.error)}</div>`;
    }
    const d = route.data;
    const traffic = d.durationSeconds - d.staticDurationSeconds;
    const when = d.departure
      ? `leaves ${new Date(d.departure).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" })}`
      : "leaving now";
    const details = [
      `${escapeHtml(d.start)} → ${escapeHtml(d.end)}`,
      when,
      traffic >= 180 ? `incl. ${formatDuration(traffic)} of traffic` : "",
    ].filter(Boolean).join(" · ");
    const skipped = d.skipped.map(dogById).filter(Boolean).map((dog) => escapeHtml(dog.name));
    return `
      <div class="route-summary-main${route.status === "loading" ? " is-updating" : ""}">
        <strong>${formatDuration(d.durationSeconds)}</strong>
        <span class="route-summary-sep">·</span>
        <strong>${formatMiles(d.distanceMeters)}</strong>
      </div>
      <div class="route-summary-detail">${details}</div>
      ${skipped.length ? `<div class="route-summary-detail is-warning">Not in the route (no map pin): ${skipped.join(", ")}</div>` : ""}
      ${optimiseHtml(run)}`;
  }

  function routeSummaryHtml(run) {
    return `<div class="route-summary" data-route-for="${run.id}" aria-live="polite">${routeSummaryInner(run)}</div>`;
  }

  // -------------------------------------------------------------------
  // Optimise order: on demand only (Google bills optimised routes at the
  // higher "Advanced" rate). Asks Routes for the quickest order of the
  // same stops, then shows what it would save; Accept saves that order.
  // A suggestion is dropped as soon as the round changes under it.
  // -------------------------------------------------------------------
  const OPTIMISE_MIN_SAVING_SECONDS = 30;
  const OPTIMISE_MIN_SAVING_METRES = 160; // ~0.1 mi

  /** Stops Google is free to reorder (dogs between the fixed ends). */
  function reorderableStops(run) {
    const s = state.settings || {};
    const stops = [];
    run.dogIds.map(dogById).filter(hasLocation).forEach((dog) => {
      const prev = stops[stops.length - 1];
      if (!prev || metresBetween(prev, dog) > 10) stops.push(dog);
    });
    let n = stops.length;
    if (!hasLocation(run.kind === "dropoff" ? s.daycare : s.base)) n -= 1;
    if (!hasLocation(run.kind === "dropoff" ? s.base : s.daycare)) n -= 1;
    return n;
  }

  function currentOptimise(run) {
    const o = state.optimise[run.id];
    return o && o.key === routeKeyFor(run) ? o : null;
  }

  function optimiseSaving(run, o) {
    const current = state.routes[run.id] && state.routes[run.id].data;
    if (!current || !o || o.status !== "ok") return null;
    const sameOrder = o.data.orderedDogIds.join() === run.dogIds.join();
    const seconds = current.durationSeconds - o.data.durationSeconds;
    const metres = current.distanceMeters - o.data.distanceMeters;
    const better = !sameOrder && (seconds >= OPTIMISE_MIN_SAVING_SECONDS ||
      (seconds >= 0 && metres >= OPTIMISE_MIN_SAVING_METRES));
    return { seconds, metres, better };
  }

  function optimiseHtml(run) {
    const route = state.routes[run.id];
    if (!route || route.status !== "ok") return "";
    const o = currentOptimise(run);
    if (!o) {
      if (reorderableStops(run) < 2) return "";
      return `<div class="route-optimise-actions">
        <button type="button" class="text-btn route-optimise-btn" data-action="optimise-route" data-run-id="${run.id}">Optimise order</button>
      </div>`;
    }
    if (o.status === "loading") {
      return `<div class="route-optimise"><div class="route-summary-detail">Finding the quickest order…</div></div>`;
    }
    if (o.status === "error") {
      return `<div class="route-optimise">
        <div class="route-summary-detail is-error">${escapeHtml(o.error)}</div>
        <div class="route-optimise-actions">
          <button type="button" class="text-btn" data-action="dismiss-optimised" data-run-id="${run.id}">Dismiss</button>
        </div>
      </div>`;
    }
    const saving = optimiseSaving(run, o);
    if (!saving || !saving.better) {
      return `<div class="route-optimise">
        <div class="route-optimise-title">This order is already the quickest.</div>
        <div class="route-optimise-actions">
          <button type="button" class="text-btn" data-action="dismiss-optimised" data-run-id="${run.id}">OK</button>
        </div>
      </div>`;
    }
    const parts = [];
    if (saving.seconds >= OPTIMISE_MIN_SAVING_SECONDS) parts.push(formatDuration(saving.seconds));
    if (saving.metres >= OPTIMISE_MIN_SAVING_METRES) parts.push(formatMiles(saving.metres));
    else if (saving.metres < -OPTIMISE_MIN_SAVING_METRES) parts.push(`${formatMiles(-saving.metres)} longer`);
    const names = o.data.orderedDogIds
      .filter((id) => !o.data.skipped.includes(id))
      .map((id) => {
        const dog = dogById(id);
        const moved = run.dogIds.indexOf(id) !== o.data.orderedDogIds.indexOf(id);
        return `<li${moved ? ' class="is-moved"' : ""}>${escapeHtml(dog ? dog.name : "Dog")}</li>`;
      }).join("");
    return `<div class="route-optimise">
      <div class="route-optimise-title">Suggested order saves <strong>${parts.join(" · ")}</strong></div>
      <div class="route-summary-detail">${formatDuration(o.data.durationSeconds)} · ${formatMiles(o.data.distanceMeters)} — shown in orange on the map</div>
      <ol class="route-optimise-list">${names}</ol>
      <div class="route-optimise-actions">
        <button type="button" class="text-btn" data-action="dismiss-optimised" data-run-id="${run.id}">Dismiss</button>
        <button type="button" class="btn-primary route-optimise-accept" data-action="accept-optimised" data-run-id="${run.id}">Use this order</button>
      </div>
    </div>`;
  }

  async function optimiseRoute(runId) {
    const run = runById(runId);
    if (!run) return;
    const key = routeKeyFor(run);
    state.optimise[run.id] = { key, status: "loading" };
    updateRouteSummary(run);
    try {
      const data = await api.planRoute({ kind: run.kind, date: run.date, dogIds: run.dogIds, optimize: true });
      if (!state.optimise[run.id] || state.optimise[run.id].key !== key) return; // dismissed or changed
      state.optimise[run.id] = { key, status: "ok", data };
    } catch (err) {
      if (!state.optimise[run.id] || state.optimise[run.id].key !== key) return;
      state.optimise[run.id] = { key, status: "error", error: err.message || "Couldn't optimise the route" };
    }
    updateRouteSummary(run);
    renderMap();
  }

  function dismissOptimised(runId) {
    const run = runById(runId);
    delete state.optimise[runId];
    if (run) updateRouteSummary(run);
    renderMap();
  }

  function acceptOptimised(runId) {
    const run = runById(runId);
    const o = run && currentOptimise(run);
    if (!o || o.status !== "ok") return;
    const saving = optimiseSaving(run, o);
    run.dogIds = o.data.orderedDogIds.slice();
    delete state.optimise[run.id];
    // The optimised route is the new current route: no second lookup.
    state.routes[run.id] = { key: routeKeyFor(run), status: "ok", data: o.data };
    renderRounds();
    saveRunStops(run);
    toast(saving && saving.seconds >= 60 ? `New order saves ${formatDuration(saving.seconds)}` : "Stops reordered");
  }

  // Update just the summary, so an open dog picker isn't re-rendered.
  function updateRouteSummary(run) {
    const el = els.roundCards.querySelector(`[data-route-for="${run.id}"]`);
    if (el) el.innerHTML = routeSummaryInner(run);
  }

  // -------------------------------------------------------------------
  // Map (Google Maps JavaScript API)
  //
  // What it shows follows the side panel:
  //   - Rounds tab, a round open: numbered pins in stop order + route line
  //   - Rounds tab, nothing open: every stop on the selected day as a dot
  //   - Dogs tab: the dogs currently listed, as dots
  // Base and daycare are always shown (one "K9" marker when they're the
  // same place). Anything can be dragged to correct it (saved as 'manual').
  // The view only re-fits when what's shown changes, not on every redraw.
  // The browser key comes from api/maps-config after sign-in.
  // -------------------------------------------------------------------
  const mapState = { map: null, Marker: null, markers: [], line: null, altLine: null, fitKey: null, pending: false };
  const SAME_PLACE_METRES = 25;

  function hasLocation(dog) {
    return typeof dog.lat === "number" && typeof dog.lng === "number";
  }

  function locationStatusText(dog) {
    if (!hasLocation(dog)) return "Not on the map yet";
    if (dog.locationSource === "manual") return "Pin placed by hand";
    if (dog.locationSource === "google") return "Located from address";
    return "Located from postcode (approximate)";
  }

  function showMapMessage(text) {
    els.mapMessage.textContent = text;
    els.mapMessage.hidden = !text;
  }

  function loadGoogleMaps(key) {
    return new Promise((resolve, reject) => {
      const callback = "__theRoundMapsReady";
      window[callback] = resolve;
      // Google calls this when the key is rejected (e.g. wrong website).
      window.gm_authFailure = () => {
        els.map.hidden = true; // hide Google's own error box under ours
        showMapMessage("Google Maps refused the browser key. In Google Cloud, check the key allows the Maps JavaScript API and this website.");
      };
      const script = document.createElement("script");
      script.src =
        "https://maps.googleapis.com/maps/api/js?key=" + encodeURIComponent(key) +
        "&v=weekly&loading=async&libraries=marker&callback=" + callback;
      script.async = true;
      script.onerror = () => reject(new Error("Couldn't load Google Maps"));
      document.head.appendChild(script);
    });
  }

  async function initMap() {
    if (!els.map) return;
    try {
      const config = await request("api/maps-config", undefined, "Couldn't load map settings");
      if (!config.browserKey) {
        showMapMessage("Map unavailable: no Google Maps browser key is set.");
        return;
      }
      await loadGoogleMaps(config.browserKey);
      const { Map } = await google.maps.importLibrary("maps");
      const { AdvancedMarkerElement } = await google.maps.importLibrary("marker");
      mapState.Marker = AdvancedMarkerElement;
      mapState.map = new Map(els.map, {
        center: { lat: MAP_HOME.center[0], lng: MAP_HOME.center[1] },
        zoom: MAP_HOME.zoom,
        mapId: config.mapId || "DEMO_MAP_ID",
        disableDefaultUI: true,
        zoomControl: true,
        zoomControlOptions: { position: google.maps.ControlPosition.RIGHT_BOTTOM },
        fullscreenControl: true,
        fullscreenControlOptions: { position: google.maps.ControlPosition.RIGHT_TOP },
        clickableIcons: false,
      });
      mapState.map.addListener("click", (e) => {
        if (state.placingDogId && e.latLng) placeDogAt(state.placingDogId, latLngOf(e.latLng));
      });
      drawMap();
    } catch (err) {
      showMapMessage(err.message || "Couldn't load the map");
    }
  }

  // Coalesce the several renders a single click can trigger into one redraw.
  function renderMap() {
    if (!mapState.map || mapState.pending) return;
    mapState.pending = true;
    requestAnimationFrame(() => {
      mapState.pending = false;
      drawMap();
    });
  }

  function latLngOf(p) {
    return typeof p.lat === "function" ? { lat: p.lat(), lng: p.lng() } : { lat: p.lat, lng: p.lng };
  }

  function metresBetween(a, b) {
    const rad = (x) => (x * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(h));
  }

  function mapContents() {
    if (state.tab === "dogs") {
      const q = state.dogsSearch.trim().toLowerCase();
      const dogs = state.dogs
        .filter((d) => state.showArchived || !d.archived)
        .filter((d) => matchesQuery(d, q));
      return { key: `dogs|${q}|${state.showArchived}`, stops: dogs.map((dog) => ({ dog })), route: false };
    }
    const run = runById(state.expandedRunId);
    if (run) {
      const stops = run.dogIds.map(dogById).filter(Boolean).map((dog, i) => ({ dog, number: i + 1 }));
      return { key: `run|${run.id}`, stops, route: true };
    }
    const iso = toISODate(state.selectedDate);
    const seen = new Set();
    const stops = [];
    runsForDate(iso).forEach((r) =>
      r.dogIds.forEach((id) => {
        const dog = dogById(id);
        if (dog && !seen.has(id)) {
          seen.add(id);
          stops.push({ dog });
        }
      })
    );
    return { key: `day|${iso}`, stops, route: false };
  }

  // Base and daycare as markers to draw: one combined marker when they're
  // effectively the same place.
  function placeMarkers() {
    const s = state.settings || {};
    const base = s.base && hasLocation(s.base) ? s.base : null;
    const daycare = s.daycare && hasLocation(s.daycare) ? s.daycare : null;
    if (base && daycare && metresBetween(base, daycare) <= SAME_PLACE_METRES) {
      return [{ keys: ["base", "daycare"], text: "K9", label: "Base & daycare", at: base }];
    }
    const out = [];
    if (base) out.push({ keys: ["base"], text: "B", label: "Base", at: base });
    if (daycare) out.push({ keys: ["daycare"], text: "D", label: "Daycare", at: daycare });
    return out;
  }

  function markerContent(className, text) {
    const el = document.createElement("div");
    el.className = className;
    if (text) el.textContent = text;
    // Advanced markers anchor at bottom-centre; centre our round pins instead.
    const wrap = document.createElement("div");
    wrap.className = "map-marker-centre";
    wrap.appendChild(el);
    return wrap;
  }

  function addMarker({ position, content, title, zIndex, onClick, onDragEnd }) {
    const marker = new mapState.Marker({
      map: mapState.map,
      position,
      content,
      title,
      zIndex,
      gmpDraggable: true,
      gmpClickable: true,
    });
    marker.addEventListener("gmp-click", () => {
      if (!state.placingDogId) onClick();
    });
    marker.addListener("dragend", () => onDragEnd(latLngOf(marker.position)));
    mapState.markers.push(marker);
  }

  function clearMap() {
    mapState.markers.forEach((m) => (m.map = null));
    mapState.markers = [];
    if (mapState.line) mapState.line.setMap(null);
    mapState.line = null;
    if (mapState.altLine) mapState.altLine.setMap(null);
    mapState.altLine = null;
  }

  function drawMap() {
    if (!mapState.map) return;
    const { key, stops, route } = mapContents();
    clearMap();

    const located = stops.filter((s) => hasLocation(s.dog));
    const points = located.map((s) => ({ lat: s.dog.lat, lng: s.dog.lng }));

    // The driving route once it's known; until then a faint straight line
    // in stop order.
    const run = route ? runById(state.expandedRunId) : null;
    if (run) ensureRoute(run); // pins or base/daycare may have moved
    const planned = run && state.routes[run.id];
    const roadPath = planned && planned.data && planned.data.path.length ? planned.data.path : null;
    if (roadPath) {
      mapState.line = new google.maps.Polyline({
        map: mapState.map,
        path: roadPath.map(([lng, lat]) => ({ lat, lng })),
        clickable: false,
        strokeColor: "#0f766e",
        strokeOpacity: planned.status === "loading" ? 0.35 : 0.85,
        strokeWeight: 5,
      });
    }
    // Suggested (optimised) order, drawn over the current route while the
    // suggestion is open.
    const suggestion = run && currentOptimise(run);
    if (suggestion && suggestion.status === "ok" && optimiseSaving(run, suggestion)?.better) {
      if (mapState.line) mapState.line.setOptions({ strokeOpacity: 0.35 });
      mapState.altLine = new google.maps.Polyline({
        map: mapState.map,
        path: suggestion.data.path.map(([lng, lat]) => ({ lat, lng })),
        clickable: false,
        strokeColor: "#d97706",
        strokeOpacity: 0.9,
        strokeWeight: 4,
        zIndex: 2,
      });
    }
    if (!roadPath && route && points.length > 1) {
      mapState.line = new google.maps.Polyline({
        map: mapState.map,
        path: points,
        clickable: false,
        strokeColor: "#0f766e",
        strokeOpacity: 0.35,
        strokeWeight: 3,
      });
    }

    located.forEach(({ dog, number }) => {
      addMarker({
        position: { lat: dog.lat, lng: dog.lng },
        content: number
          ? markerContent("map-pin", String(number))
          : markerContent(`map-dot${dog.archived ? " is-archived" : ""}`),
        title: dog.name,
        zIndex: number ? 1000 - number : 1,
        onClick: () => openDetailSheet(dog.id),
        onDragEnd: (latlng) => moveDogPin(dog.id, latlng),
      });
    });

    const places = placeMarkers();
    places.forEach((p) => {
      addMarker({
        position: { lat: p.at.lat, lng: p.at.lng },
        content: markerContent(`map-place${p.text.length > 1 ? " is-wide" : ""}`, p.text),
        title: p.label,
        zIndex: 2000,
        onClick: openSettingsSheet,
        onDragEnd: (latlng) => movePlacePin(p.keys, p.label, latlng),
      });
    });
    // An open round's view includes base and daycare (its start/end points).
    if (route) places.forEach((p) => points.push({ lat: p.at.lat, lng: p.at.lng }));

    if (key !== mapState.fitKey && points.length) {
      mapState.fitKey = key;
      if (points.length === 1) {
        mapState.map.setCenter(points[0]);
        mapState.map.setZoom(Math.max(mapState.map.getZoom(), 14));
      } else {
        const bounds = new google.maps.LatLngBounds();
        points.forEach((p) => bounds.extend(p));
        mapState.map.fitBounds(bounds, 56);
        google.maps.event.addListenerOnce(mapState.map, "idle", () => {
          if (mapState.map.getZoom() > 16) mapState.map.setZoom(16);
        });
      }
    }
  }

  function roundCoords(latlng) {
    return { lat: Number(latlng.lat.toFixed(6)), lng: Number(latlng.lng.toFixed(6)) };
  }

  async function saveDogLocation(dogId, latlng) {
    const updated = await api.patchDog(dogId, roundCoords(latlng));
    return replaceDog(updated);
  }

  async function moveDogPin(dogId, latlng) {
    try {
      const dog = await saveDogLocation(dogId, latlng);
      toast(`${dog.name}'s pin moved`);
    } catch (err) {
      toast(err.message || "Failed to move pin");
    }
    renderMap();
  }

  async function movePlacePin(keys, label, latlng) {
    const coords = roundCoords(latlng);
    try {
      const payload = {};
      keys.forEach((k) => (payload[k] = coords));
      state.settings = await api.patchSettings(payload);
      toast(`${label} pin moved`);
    } catch (err) {
      toast(err.message || "Failed to move pin");
    }
    renderMap();
  }

  // "Place on map" from the dog dialog: the dialog steps aside (unsaved
  // edits stay in it), the next click on the map sets the location, then
  // the dialog comes back.
  function startPlacing(dogId) {
    const dog = dogById(dogId);
    if (!dog || !mapState.map) return;
    state.placingDogId = dogId;
    els.detailOverlay.hidden = true;
    els.placeBannerText.textContent = `Tap the map to place ${dog.name}`;
    els.placeBanner.hidden = false;
    mapState.map.setOptions({ draggableCursor: "crosshair" });
    if (hasLocation(dog)) {
      mapState.map.setCenter({ lat: dog.lat, lng: dog.lng });
      mapState.map.setZoom(Math.max(mapState.map.getZoom(), 16));
    }
  }

  function stopPlacing() {
    state.placingDogId = null;
    els.placeBanner.hidden = true;
    if (mapState.map) mapState.map.setOptions({ draggableCursor: null });
    if (els.detailSheet.innerHTML) els.detailOverlay.hidden = false;
  }

  async function placeDogAt(dogId, latlng) {
    try {
      const dog = await saveDogLocation(dogId, latlng);
      const status = els.detailSheet.querySelector("#locationStatus");
      if (status) status.textContent = locationStatusText(dog);
      const btn = els.detailSheet.querySelector("#placeOnMapBtn");
      if (btn) btn.textContent = "Move pin";
      renderRounds();
      if (state.tab === "dogs") renderDogsList();
      toast(`${dog.name} placed on the map`);
    } catch (err) {
      toast(err.message || "Failed to save location");
    }
    stopPlacing();
  }

  // -------------------------------------------------------------------
  // Settings sheet: base + daycare addresses (start/end of every run) and
  // default departure times used for traffic-aware routing.
  // -------------------------------------------------------------------
  function placeStatusHtml(place) {
    if (!place || (!place.address && !place.postcode)) return "";
    if (!hasLocation(place)) return `<div class="location-status is-missing">Couldn't find this address on the map. Check it, or drag its pin once placed.</div>`;
    return `<div class="location-status">${escapeHtml(locationStatusText(place))}</div>`;
  }

  function placeFieldsHtml(key, title, hint, place) {
    return `
      <section class="settings-section">
        <h3 class="settings-section-title">${title}</h3>
        <p class="settings-hint">${hint}</p>
        <div class="field-group">
          <label class="field-label" for="${key}Address">Address</label>
          <input class="field-input" id="${key}Address" value="${escapeHtml(place.address)}" autocomplete="off" />
        </div>
        <div class="field-group">
          <label class="field-label" for="${key}Postcode">Postcode</label>
          <input class="field-input mono" id="${key}Postcode" value="${escapeHtml(place.postcode)}" autocomplete="off" />
          ${placeStatusHtml(place)}
        </div>
      </section>`;
  }

  function openSettingsSheet() {
    const settings = state.settings || {
      base: { address: "", postcode: "" },
      daycare: { address: "", postcode: "" },
      departures: { collection: "06:30", dropoff: "15:30" },
    };
    els.settingsSheet.classList.add("sheet--pinned");
    els.settingsSheet.innerHTML = `
      <div class="sheet-header">
        <h2 class="sheet-title" id="settingsTitle">Settings</h2>
        <button type="button" class="sheet-close" data-action="close" aria-label="Close">✕</button>
      </div>
      <form class="sheet-body" id="settingsForm">
        ${placeFieldsHtml("base", "Base", "Where the van starts collection runs and finishes drop-off runs.", settings.base)}
        ${placeFieldsHtml("daycare", "Daycare", "Where collection runs finish and drop-off runs start.", settings.daycare)}
        <section class="settings-section">
          <h3 class="settings-section-title">Departure times</h3>
          <p class="settings-hint">Used to estimate traffic for future runs. Today's runs use the current time.</p>
          <div class="field-row">
            <div class="field-group field-grow">
              <label class="field-label" for="departCollection">Collection</label>
              <input class="field-input mono" type="time" id="departCollection" value="${escapeHtml(settings.departures.collection)}" required />
            </div>
            <div class="field-group field-grow">
              <label class="field-label" for="departDropoff">Drop-off</label>
              <input class="field-input mono" type="time" id="departDropoff" value="${escapeHtml(settings.departures.dropoff)}" required />
            </div>
          </div>
        </section>
      </form>
      <div class="sheet-actions">
        <button type="button" class="btn-secondary" data-action="close">Cancel</button>
        <button type="submit" class="btn-primary" form="settingsForm">Save</button>
      </div>
    `;

    els.settingsSheet.querySelectorAll("[data-action='close']").forEach((b) =>
      b.addEventListener("click", closeSettingsSheet)
    );
    els.settingsSheet.querySelector("#settingsForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const value = (id) => els.settingsSheet.querySelector(id).value.trim();
      const payload = {
        base: { address: value("#baseAddress"), postcode: value("#basePostcode") },
        daycare: { address: value("#daycareAddress"), postcode: value("#daycarePostcode") },
        departures: { collection: value("#departCollection"), dropoff: value("#departDropoff") },
      };
      const saveBtn = els.settingsSheet.querySelector("button[type='submit']");
      saveBtn.disabled = true;
      try {
        state.settings = await api.patchSettings(payload);
        renderMap();
        const missing = ["base", "daycare"].filter((k) => {
          const p = state.settings[k];
          return (p.address || p.postcode) && !hasLocation(p);
        });
        if (missing.length) {
          // Keep the dialog open so the "couldn't find" note is visible.
          openSettingsSheet();
          toast("Saved, but an address couldn't be found on the map");
        } else {
          closeSettingsSheet();
          toast("Settings saved");
        }
      } catch (err) {
        saveBtn.disabled = false;
        toast(err.message || "Failed to save settings");
      }
    });

    els.settingsOverlay.hidden = false;
  }

  function closeSettingsSheet() {
    els.settingsOverlay.hidden = true;
    els.settingsSheet.innerHTML = "";
  }

  // -------------------------------------------------------------------
  // Event wiring
  // -------------------------------------------------------------------
  function wireEvents() {
    els.tabs.forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));

    // Day strip
    // Week arrows keep the same weekday (Wed → next Wed).
    const shiftWeek = (n) => selectDate(weekdayOnOrAfter(addDays(state.selectedDate, n * 7)));
    els.prevDayBtn.addEventListener("click", () => shiftWeek(-1));
    els.nextDayBtn.addEventListener("click", () => shiftWeek(1));
    els.dayChips.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-date]");
      if (chip) selectDate(fromISODate(chip.dataset.date));
    });
    els.addRoundBtn.addEventListener("click", () => openRoundSheet(null));

    // Round cards (delegated)
    els.roundCards.addEventListener("click", (e) => {
      const target = e.target.closest("[data-action]");
      if (!target) return;
      const { action, runId, dogId } = target.dataset;
      const cardRunId = target.closest(".round-card")?.dataset.runId;
      switch (action) {
        case "toggle-round": return toggleRound(runId);
        case "open-detail": return openDetailSheet(dogId);
        case "remove-stop": return removeStop(cardRunId, dogId);
        case "edit-round": return openRoundSheet(runId);
        case "delete-round": return deleteRound(runId);
        case "pick-dog": return pickDog(dogId);
        case "optimise-route": return optimiseRoute(runId);
        case "accept-optimised": return acceptOptimised(runId);
        case "dismiss-optimised": return dismissOptimised(runId);
        case "toggle-picker":
          e.preventDefault();
          if (state.picker.open) closePicker();
          else openPicker();
          pickerInput()?.focus();
          return;
      }
    });
    els.roundCards.addEventListener("mousedown", (e) => {
      // Keep focus in the input while clicking an option.
      if (e.target.closest(".dog-picker-menu")) e.preventDefault();
    });
    els.roundCards.addEventListener("input", (e) => {
      if (!e.target.classList.contains("dog-picker-input")) return;
      state.picker.query = e.target.value;
      state.picker.activeIndex = 0;
      state.picker.open = true;
      renderPickerMenu();
    });
    els.roundCards.addEventListener("focusin", (e) => {
      if (e.target.classList.contains("dog-picker-input") && !state.picker.suppressFocusOpen) openPicker();
    });
    els.roundCards.addEventListener("focusout", (e) => {
      if (!e.target.classList.contains("dog-picker-input")) return;
      setTimeout(() => {
        if (!els.roundCards.querySelector(".dog-picker")?.contains(document.activeElement)) {
          state.picker.open = false;
          renderPickerMenu();
        }
      }, 0);
    });
    els.roundCards.addEventListener("keydown", (e) => {
      if (e.target.classList.contains("dog-picker-input")) return onPickerKeydown(e);
      const handle = e.target.closest(".drag-handle");
      if (handle) onHandleKeydown(e, handle);
    });
    els.roundCards.addEventListener("pointerdown", (e) => {
      const handle = e.target.closest(".drag-handle");
      if (handle && e.button === 0) startDrag(e, handle);
    });

    // Dogs tab
    els.dogsSearch.addEventListener(
      "input",
      debounce((e) => {
        state.dogsSearch = e.target.value;
        renderDogsList();
      }, 150)
    );
    els.showArchived.addEventListener("change", () => {
      state.showArchived = els.showArchived.checked;
      renderDogsList();
    });
    els.addDogBtn.addEventListener("click", openAddSheet);
    els.settingsBtn.addEventListener("click", openSettingsSheet);
    els.dogsList.addEventListener("click", (e) => {
      const detailBtn = e.target.closest("[data-action='open-detail']");
      if (detailBtn) return openDetailSheet(detailBtn.dataset.dogId);
      const kebabBtn = e.target.closest("[data-action='kebab-dog']");
      if (kebabBtn) {
        const dog = dogById(kebabBtn.dataset.dogId);
        if (dog) openContextMenu(kebabBtn, kebabItemsForDog(dog));
      }
    });

    // Context menu dismissal
    document.addEventListener("click", (e) => {
      if (els.contextMenu.hidden) return;
      if (!els.contextMenu.contains(e.target) && !e.target.closest("[data-action^='kebab']")) {
        closeContextMenu();
      }
    });

    // Overlays: click backdrop or press Escape to close
    const overlays = [
      [els.roundOverlay, closeRoundSheet],
      [els.detailOverlay, closeDetailSheet],
      [els.addOverlay, closeAddSheet],
      [els.settingsOverlay, closeSettingsSheet],
    ];
    overlays.forEach(([overlay, close]) => {
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) close();
      });
    });
    els.placeCancelBtn.addEventListener("click", stopPlacing);
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (state.placingDogId) return stopPlacing();
      closeContextMenu();
      overlays.forEach(([overlay, close]) => {
        if (!overlay.hidden) close();
      });
    });
  }

  // -------------------------------------------------------------------
  // Tooltips: any element with data-tooltip shows a small floating label on
  // hover or keyboard focus (tap focuses it on touch screens). One fixed
  // element so it isn't clipped by rows that hide overflow.
  // -------------------------------------------------------------------
  function wireTooltips() {
    const tip = document.createElement("div");
    tip.className = "tooltip";
    tip.setAttribute("role", "tooltip");
    tip.hidden = true;
    document.body.appendChild(tip);

    function show(target) {
      tip.textContent = target.dataset.tooltip;
      tip.hidden = false;
      const rect = target.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      let left = rect.left + rect.width / 2 - tipRect.width / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
      let top = rect.top - tipRect.height - 6;
      if (top < 8) top = rect.bottom + 6;
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    }

    function hide() {
      tip.hidden = true;
    }

    document.addEventListener("mouseover", (e) => {
      const target = e.target.closest("[data-tooltip]");
      if (target) show(target);
    });
    document.addEventListener("mouseout", (e) => {
      if (e.target.closest("[data-tooltip]")) hide();
    });
    document.addEventListener("focusin", (e) => {
      const target = e.target.closest("[data-tooltip]");
      if (target) show(target);
      else hide();
    });
    document.addEventListener("focusout", hide);
    document.addEventListener("scroll", hide, true);
  }

  // -------------------------------------------------------------------
  // Init
  // -------------------------------------------------------------------
  async function init() {
    wireEvents();
    wireTooltips();
    initMap();
    restoreViewFromUrl();
    switchTab(state.tab);
    try {
      const [dogs, runs, settings] = await Promise.all([
        api.getDogs(),
        api.getRuns(),
        api.getSettings().catch(() => null), // the map still works without it
      ]);
      state.dogs = dogs;
      state.runs = runs;
      state.settings = settings;
      // A round in the URL wins over the date: jump to its day, or drop it
      // if it no longer exists.
      const round = runById(state.expandedRunId);
      if (round) state.selectedDate = fromISODate(round.date);
      else state.expandedRunId = null;
      switchTab(state.tab);
    } catch (err) {
      toast(err.message || "Failed to load data");
      console.error(err);
    }
  }

  init();
})();
