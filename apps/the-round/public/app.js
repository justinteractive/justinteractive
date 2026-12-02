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
  const STRIP_RADIUS = 2; // day strip shows selected day ± 2 → 5 chips
  const PICKER_LIMIT = 50;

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
    dayTitle: document.getElementById("dayTitle"),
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
  };

  // -------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------
  const state = {
    dogs: [],
    runs: [],
    tab: "rounds",
    selectedDate: startOfDay(new Date()),
    expandedRunId: null,
    dogsSearch: "",
    showArchived: false,
    picker: { runId: null, query: "", open: false, activeIndex: 0 },
  };

  // -------------------------------------------------------------------
  // Date helpers
  // -------------------------------------------------------------------
  function startOfDay(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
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
  // Tabs
  // -------------------------------------------------------------------
  function switchTab(tab) {
    state.tab = tab;
    els.tabs.forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    els.roundsTab.hidden = tab !== "rounds";
    els.dogsTab.hidden = tab !== "dogs";
    if (tab === "dogs") renderDogsList();
    else renderRoundsTab();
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
    els.dayTitle.textContent = formatDayTitle(state.selectedDate);
    renderRounds();
  }

  function renderDayStrip() {
    const selectedIso = toISODate(state.selectedDate);
    const datesWithRuns = new Set(state.runs.map((r) => r.date));
    let html = "";
    for (let offset = -STRIP_RADIUS; offset <= STRIP_RADIUS; offset++) {
      const day = addDays(state.selectedDate, offset);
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
    const runs = runsForDate(toISODate(state.selectedDate));
    if (runs.length === 0) {
      els.roundCards.innerHTML = `<p class="empty-state">No rounds on this day yet.</p>`;
      return;
    }
    els.roundCards.innerHTML = runs.map(roundCardHtml).join("");
    if (state.expandedRunId) renderPickerMenu();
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
        ? dogs.map((d) => escapeHtml(d.name)).join(" · ")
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
            <div class="dog-name">${escapeHtml(dog.name)}</div>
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
              <div class="opt-name">${escapeHtml(dog.name)}</div>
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
                ${escapeHtml(dog.name)}
                <span class="size-badge">${escapeHtml(dog.size)}</span>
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
    const title = run ? run.title : "";
    const date = run ? run.date : toISODate(state.selectedDate);

    els.roundSheet.innerHTML = `
      <div class="sheet-header">
        <h2 class="sheet-title">${run ? "Edit round" : "New round"}</h2>
        <button type="button" class="sheet-close" data-action="close" aria-label="Close">✕</button>
      </div>
      <form id="roundForm">
        <div class="field-group">
          <label class="field-label" for="roundTitle">Driver and time</label>
          <input class="field-input" id="roundTitle" placeholder="e.g. Alex AM" value="${escapeHtml(title)}" required />
          <p class="field-hint">Include AM or PM to tag the round's time.</p>
        </div>
        <div class="field-group">
          <label class="field-label" for="roundDate">Date</label>
          <input class="field-input" id="roundDate" type="date" value="${date}" required />
        </div>
        <div class="sheet-actions">
          <button type="submit" class="btn-primary">${run ? "Save" : "Create round"}</button>
        </div>
      </form>
    `;

    els.roundSheet.querySelector("[data-action='close']").addEventListener("click", closeRoundSheet);
    els.roundSheet.querySelector("#roundForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const newTitle = els.roundSheet.querySelector("#roundTitle").value.trim();
      const newDate = els.roundSheet.querySelector("#roundDate").value;
      if (!newTitle || !newDate) {
        toast("Driver and date are required");
        return;
      }
      try {
        let saved;
        if (run) {
          saved = await api.patchRun(run.id, { title: newTitle, date: newDate });
          Object.assign(run, saved);
        } else {
          saved = await api.createRun({ title: newTitle, date: newDate });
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
    els.roundSheet.querySelector("#roundTitle").focus();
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
    els.detailSheet.innerHTML = `
      <div class="sheet-header">
        <h2 class="sheet-title">${escapeHtml(dog.name)}</h2>
        <button type="button" class="sheet-close" data-action="close" aria-label="Close">✕</button>
      </div>

      <div class="photo-upload">
        ${dogAvatarHtml(dog, "photo-preview")}
        <div>
          <label class="label-btn" for="photoInput">Change photo</label>
          <input type="file" id="photoInput" accept="image/*" hidden />
        </div>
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
        <label class="field-label" for="fieldKeysafe">Keysafe code</label>
        <input class="field-input mono" id="fieldKeysafe" value="${escapeHtml(dog.keysafe)}" placeholder="e.g. 1234" />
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

      <div class="sheet-actions">
        <button type="button" class="btn-secondary" id="archiveBtn">
          ${dog.archived ? "Restore dog" : "Archive dog"}
        </button>
        <button type="button" class="btn-primary" id="saveFieldsBtn">Save</button>
      </div>
    `;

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
        instructions: els.detailSheet.querySelector("#fieldInstructions").value.trim(),
        phone: els.detailSheet.querySelector("#fieldPhone").value.trim(),
      };
      try {
        const updated = await api.patchDog(dog.id, payload);
        replaceDog(updated);
        renderDogsList();
        renderRounds();
        toast("Saved");
      } catch (err) {
        toast(err.message || "Failed to save");
      }
    });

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
          <label class="field-label" for="newSize">Size *</label>
          <select class="field-select" id="newSize" required>
            <option value="S">Small</option>
            <option value="M">Medium</option>
            <option value="L">Large</option>
          </select>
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
        size: els.addSheet.querySelector("#newSize").value,
        address: value("#newAddress"),
        postcode: value("#newPostcode"),
        keysafe: value("#newKeysafe"),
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
  // Event wiring
  // -------------------------------------------------------------------
  function wireEvents() {
    els.tabs.forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));

    // Day strip
    els.prevDayBtn.addEventListener("click", () => selectDate(addDays(state.selectedDate, -1)));
    els.nextDayBtn.addEventListener("click", () => selectDate(addDays(state.selectedDate, 1)));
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
    ];
    overlays.forEach(([overlay, close]) => {
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) close();
      });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      closeContextMenu();
      overlays.forEach(([overlay, close]) => {
        if (!overlay.hidden) close();
      });
    });
  }

  // -------------------------------------------------------------------
  // Init
  // -------------------------------------------------------------------
  async function init() {
    wireEvents();
    renderRoundsTab();
    try {
      const [dogs, runs] = await Promise.all([api.getDogs(), api.getRuns()]);
      state.dogs = dogs;
      state.runs = runs;
      renderRoundsTab();
    } catch (err) {
      toast(err.message || "Failed to load data");
      console.error(err);
    }
  }

  init();
})();
