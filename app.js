/* Bourke family hub — calendar, to-dos and shopping list.
   Reads everything from the family Google account through a small
   Google Apps Script (see google/Code.gs). No family data lives here. */
(function () {
  "use strict";

  var CFG = window.LBP_CONFIG || {};
  var PEOPLE = CFG.people || [];
  var FAMILY = CFG.family || { name: "Family", color: "#C6DDF5", ink: "#36475A", strong: "#3B6A9A", tick: "#7FAEDD" };
  var KEY_STORE = "lbp.familyCode";
  var VIEW_STORE = "lbp.view";
  var DEMO = !CFG.endpoint || /[?&]demo\b/.test(location.search);
  var IDLE_RESET_MS = 5 * 60 * 1000;

  var state = {
    view: "week",
    anchor: startOfDay(new Date()),
    filter: null,
    events: [],
    loaded: null,           // {start, end} of fetched range
    lists: {},
    adding: null,           // list name with an open add box
    lastSync: null,
    error: null
  };

  var $ = function (id) { return document.getElementById(id); };

  // ---------- small helpers ----------
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; } }
  function startOfDay(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function startOfWeek(d) { var x = startOfDay(d); var wd = (x.getDay() + 6) % 7; return addDays(x, -wd); }
  function startOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function ymd(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function parseYmd(s) { var p = s.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function fmtTime(d) { return d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }).replace(/\s?([ap])\.?m\.?/i, " $1m").toLowerCase(); }
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }

  function personByName(n) {
    var t = String(n).trim().toLowerCase();
    if (!t) return null;
    if (t === FAMILY.name.toLowerCase() || t === "everyone" || t === "all") return FAMILY;
    for (var i = 0; i < PEOPLE.length; i++) {
      var p = PEOPLE[i];
      if (p.name.toLowerCase() === t) return p;
      if ((p.aliases || []).some(function (a) { return a.toLowerCase() === t; })) return p;
    }
    return null;
  }

  // "Ava, Luka: Swimming" -> who [Ava, Luka], name "Swimming"
  function tagEvent(raw) {
    var title = raw.title || "(no title)";
    var who = [FAMILY], name = title;
    var m = title.match(/^\s*([^:]{1,60}):\s*(.+)$/);
    if (m) {
      var parts = m[1].split(/\s*(?:,|&|\+|\band\b)\s*/i).filter(Boolean);
      var found = parts.map(personByName);
      if (found.length && found.every(Boolean)) {
        who = found.filter(function (p, i) { return found.indexOf(p) === i; });
        if (who.length > 1) who = who.filter(function (p) { return p !== FAMILY; }) || who;
        name = m[2];
      }
    }
    var start, end;
    if (raw.allDay) {
      start = parseYmd(raw.start);
      end = raw.end ? parseYmd(raw.end) : addDays(start, 1);   // end is exclusive
    } else {
      start = new Date(raw.start);
      end = raw.end ? new Date(raw.end) : start;
    }
    return { id: raw.id, name: name, who: who, start: start, end: end, allDay: !!raw.allDay };
  }

  function eventsOn(day) {
    var dayStart = startOfDay(day), dayEnd = addDays(dayStart, 1);
    return state.events.filter(function (ev) {
      if (state.filter && ev.who.indexOf(state.filter) === -1) return false;
      if (ev.allDay) return ev.start < dayEnd && ev.end > dayStart;
      return (ev.start < dayEnd && ev.end > dayStart) || (ev.start >= dayStart && ev.start < dayEnd);
    }).sort(function (a, b) {
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      return a.start - b.start;
    });
  }

  function evStyle(ev) {
    if (ev.who.length > 1) {
      var n = ev.who.length, stops = ev.who.map(function (p, i) {
        return p.color + " " + Math.round(i / n * 100) + "% " + Math.round((i + 1) / n * 100) + "%";
      });
      return "background: linear-gradient(90deg, " + stops.join(", ") + ")";
    }
    return "background:" + ev.who[0].color;
  }

  function timeLabel(ev, day) {
    if (ev.allDay) return "";
    var s = ev.start;
    if (day && !sameDay(s, day)) return "until " + fmtTime(ev.end);
    return fmtTime(s);
  }

  function eventHTML(ev, day, withWho) {
    var t = timeLabel(ev, day);
    var whoTxt = ev.who.map(function (p) { return p.name; }).join(" + ");
    var label = esc((t ? t + ", " : "") + ev.name + ", " + whoTxt);
    var inner = (t ? '<span class="t">' + esc(t) + (ev.who.length > 1 ? " · " + esc(whoTxt) : "") + "</span>" : (ev.who.length > 1 ? '<span class="t">' + esc(whoTxt) + "</span>" : "")) +
      '<span class="n">' + esc(ev.name) + "</span>" +
      (withWho && ev.who.length === 1 ? '<span class="who">' + esc(whoTxt) + "</span>" : "");
    var cls = "ev" + (ev.allDay ? " allday" : "") + (ev.who.length > 1 ? " multi" : "");
    if (ev.who.length > 1) inner = '<span class="inner">' + inner + "</span>";
    return '<div class="' + cls + '" style="' + evStyle(ev) + '" aria-label="' + label + '">' + inner + "</div>";
  }

  // ---------- rendering ----------
  function renderClock() {
    var now = new Date();
    var t = fmtTime(now).split(" ");
    $("time").innerHTML = esc(t[0]) + "<small>" + esc(t[1] || "") + "</small>";
    $("dow").textContent = now.toLocaleDateString("en-AU", { weekday: "long" });
    $("dmy").textContent = now.toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });
  }

  function renderLegend() {
    var box = $("legend");
    box.innerHTML = "";
    PEOPLE.concat([FAMILY]).forEach(function (p) {
      var b = el("button", "chip" + (state.filter === p ? " on" : ""));
      b.style.background = p.color;
      b.setAttribute("aria-pressed", state.filter === p ? "true" : "false");
      b.innerHTML = '<span class="initial" style="color:' + p.strong + '">' + esc(p.name.charAt(0)) + "</span>" + esc(p.name);
      b.addEventListener("click", function () { state.filter = state.filter === p ? null : p; render(); });
      box.appendChild(b);
    });
    box.classList.toggle("filtering", !!state.filter);
  }

  function renderViews() {
    document.querySelectorAll(".views button").forEach(function (b) {
      b.setAttribute("aria-selected", b.dataset.view === state.view ? "true" : "false");
    });
  }

  function renderWeek(cal) {
    var start = startOfWeek(state.anchor), today = startOfDay(new Date());
    var end = addDays(start, 6);
    var narrow = window.matchMedia && window.matchMedia("(max-width: 820px)").matches;
    $("calTitle").textContent = start.getMonth() === end.getMonth()
      ? start.getDate() + " – " + end.toLocaleDateString("en-AU", { day: "numeric", month: narrow ? "short" : "long", year: narrow ? undefined : "numeric" })
      : start.toLocaleDateString("en-AU", { day: "numeric", month: "short" }) + " – " + end.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
    var grid = el("div", "week");
    for (var i = 0; i < 7; i++) {
      var d = addDays(start, i), evs = eventsOn(d);
      var col = el("div", "day-col" + (sameDay(d, today) ? " is-today" : ""));
      col.innerHTML = '<div class="day-head"><div class="d">' + d.toLocaleDateString("en-AU", { weekday: "short" }) + '</div><div class="num">' + d.getDate() + "</div></div>";
      var list = el("div", "evs");
      list.innerHTML = evs.length ? evs.map(function (ev) { return eventHTML(ev, d); }).join("") : '<div class="empty">Nothing on</div>';
      col.appendChild(list);
      grid.appendChild(col);
    }
    cal.appendChild(grid);
  }

  function renderDay(cal) {
    var d = state.anchor, today = startOfDay(new Date());
    var lead = sameDay(d, today) ? "Today, " : sameDay(d, addDays(today, 1)) ? "Tomorrow, " : "";
    $("calTitle").textContent = lead + d.toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" });
    var evs = eventsOn(d);
    var box = el("div", "dayview");
    box.innerHTML = evs.length ? evs.map(function (ev) { return eventHTML(ev, d, true); }).join("") : '<div class="big-empty">Nothing on. Enjoy the quiet!</div>';
    cal.appendChild(box);
  }

  function renderMonth(cal) {
    var first = startOfMonth(state.anchor), gridStart = startOfWeek(first), today = startOfDay(new Date());
    $("calTitle").textContent = first.toLocaleDateString("en-AU", { month: "long", year: "numeric" });
    var grid = el("div", "month");
    ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].forEach(function (w) { grid.appendChild(el("div", "wd", w)); });
    var weeks = Math.ceil(((first.getDay() + 6) % 7 + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7);
    for (var i = 0; i < weeks * 7; i++) {
      (function (d) {
        var evs = eventsOn(d);
        var cell = el("button", "mcell" + (d.getMonth() !== first.getMonth() ? " other" : "") + (sameDay(d, today) ? " is-today" : ""));
        cell.setAttribute("aria-label", d.toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" }) + ", " + evs.length + " events");
        var html = '<span class="mn">' + d.getDate() + "</span>";
        evs.slice(0, 3).forEach(function (ev) { html += '<span class="mpill" style="' + evStyle(ev) + '">' + esc((ev.allDay ? "" : fmtTime(ev.start) + " ") + ev.name) + "</span>"; });
        if (evs.length > 3) html += '<span class="more">+' + (evs.length - 3) + " more</span>";
        cell.innerHTML = html;
        cell.addEventListener("click", function () { state.anchor = d; setView("day"); });
        grid.appendChild(cell);
      })(addDays(gridStart, i));
    }
    cal.appendChild(grid);
  }

  function renderCal() {
    var cal = $("cal");
    cal.innerHTML = "";
    if (state.view === "day") renderDay(cal);
    else if (state.view === "month") renderMonth(cal);
    else renderWeek(cal);
    var s = "";
    if (DEMO) s = "Sample events. Add the Google address in config.js to show the real calendar.";
    else if (state.error) s = state.error;
    else if (state.lastSync) s = "Updated " + fmtTime(state.lastSync);
    $("status").textContent = s;
  }

  function itemHTML(listName, it, tick) {
    return '<label class="item' + (it.done ? " done" : "") + '"><input type="checkbox" data-list="' + esc(listName) + '" data-id="' + esc(it.id) + '"' + (it.done ? " checked" : "") + ' style="accent-color:' + tick + '"><span>' + esc(it.text) + "</span></label>";
  }

  function addRowHTML(listName) {
    if (state.adding !== listName) return "";
    return '<form class="add-row" data-list="' + esc(listName) + '"><label class="sr-only" for="add-' + esc(listName) + '">New item for ' + esc(listName) + '</label><input id="add-' + esc(listName) + '" type="text" enterkeyhint="done" autocomplete="off" placeholder="Add an item"><button type="submit">Add</button></form>';
  }

  function renderLists() {
    var todos = $("todos");
    var names = CFG.todoPeople || PEOPLE.map(function (p) { return p.name; });
    todos.innerHTML = names.map(function (n) {
      var p = personByName(n) || FAMILY, items = state.lists[n] || [];
      return '<div class="group"><div class="group-head"><span class="group-name" style="color:' + p.strong + '">' + esc(n) +
        '</span><button class="add-small" data-add="' + esc(n) + '" aria-label="Add a to-do for ' + esc(n) + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button></div>' +
        (items.length ? items.map(function (it) { return itemHTML(n, it, p.tick); }).join("") : '<div class="none">All done</div>') +
        addRowHTML(n) + "</div>";
    }).join("");
    var shop = state.lists.Shopping || [];
    $("shopping").innerHTML = (shop.length ? shop.map(function (it) { return itemHTML("Shopping", it, "#8C8780"); }).join("") : '<div class="none">Nothing on the list</div>') + addRowHTML("Shopping");
    if (state.adding) {
      var inp = document.getElementById("add-" + state.adding);
      if (inp) inp.focus();
    }
  }

  function render() {
    renderLegend();
    renderViews();
    renderCal();
    renderLists();
  }

  // ---------- data ----------
  function neededRange() {
    var a = state.anchor;
    return { start: addDays(startOfWeek(startOfMonth(a)), -7), end: addDays(startOfMonth(new Date(a.getFullYear(), a.getMonth() + 1, 1)), 14) };
  }

  function api(params) {
    var key = store(KEY_STORE);
    var qs = Object.keys(params).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]); }).join("&");
    return fetch(CFG.endpoint + "?" + qs + "&key=" + encodeURIComponent(key || ""), { cache: "no-store" })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data && data.error === "locked") { store(KEY_STORE, null); showLock("That PIN didn't work. Try again. (Too many wrong tries locks it for an hour.)"); throw new Error("locked"); }
        if (data && data.error) throw new Error(data.error);
        return data;
      });
  }

  function apiPost(body) {
    body.key = store(KEY_STORE);
    return fetch(CFG.endpoint, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data && data.error === "locked") { store(KEY_STORE, null); showLock("Please enter the family PIN again."); throw new Error("locked"); }
        if (data && data.error) throw new Error(data.error);
        return data;
      });
  }

  // Fetch a wide window (2 months back, a year ahead) in one go, so flicking
  // between days, weeks and months never has to wait for Google.
  var CACHE_STORE = "lbp.cache";
  var inFlight = null;

  function wideRange(r) {
    var today = startOfDay(new Date());
    var s = addDays(today, -62), e = addDays(today, 400);
    return { start: r.start < s ? r.start : s, end: r.end > e ? r.end : e };
  }

  function applyData(data, range) {
    state.events = (data.events || []).map(tagEvent);
    state.lists = data.lists || {};
    state.loaded = range;
  }

  function saveCache(data, range) {
    try { localStorage.setItem(CACHE_STORE, JSON.stringify({ data: data, start: ymd(range.start), end: ymd(range.end), at: Date.now() })); } catch (e) {}
  }

  function loadCache() {
    try {
      var c = JSON.parse(localStorage.getItem(CACHE_STORE) || "null");
      if (!c || !c.data) return;
      applyData(c.data, { start: parseYmd(c.start), end: parseYmd(c.end) });
      state.lastSync = new Date(c.at);
    } catch (e) {}
  }

  function load(force) {
    var r = neededRange();
    if (DEMO) { demoLoad(r); render(); return Promise.resolve(); }
    if (!store(KEY_STORE)) { showLock(); return Promise.resolve(); }

    render();   // always show what we have straight away
    var covered = state.loaded && r.start >= state.loaded.start && r.end <= state.loaded.end;
    if (!force && covered) return Promise.resolve();
    if (inFlight) return inFlight;

    var range = wideRange(r);
    inFlight = api({ action: "data", start: ymd(range.start), end: ymd(range.end) }).then(function (data) {
      applyData(data, range);
      saveCache(data, range);
      state.lastSync = new Date();
      state.error = null;
      hideLock();
      if (!state.adding) render(); else { renderCal(); }
    }).catch(function (e) {
      if (e.message === "locked") { try { localStorage.removeItem(CACHE_STORE); } catch (x) {} return; }
      state.error = "Can't reach Google right now. Showing the last update" + (state.lastSync ? " from " + fmtTime(state.lastSync) : "") + ".";
      renderCal();
    }).then(function () { inFlight = null; });
    return inFlight;
  }

  function findItem(list, id) { return (state.lists[list] || []).filter(function (it) { return it.id === id; })[0]; }

  function toggleItem(list, id, done) {
    var it = findItem(list, id);
    if (it) { it.done = done; renderLists(); }
    if (DEMO) return;
    apiPost({ action: "toggle", list: list, id: id, done: done }).catch(function () { if (it) { it.done = !done; renderLists(); } state.error = "Couldn't save that tick. Try again."; renderCal(); });
  }

  function addItem(list, text) {
    text = text.trim();
    if (!text) return;
    var tmp = { id: "tmp-" + Date.now(), text: text, done: false };
    (state.lists[list] = state.lists[list] || []).push(tmp);
    state.adding = null;
    renderLists();
    if (DEMO) return;
    apiPost({ action: "add", list: list, text: text }).then(function (data) {
      if (data.item) { tmp.id = data.item.id; }
    }).catch(function () {
      state.lists[list] = state.lists[list].filter(function (i) { return i !== tmp; });
      state.error = "Couldn't add “" + text + "”. Try again.";
      render();
    });
  }

  // ---------- add event ----------
  var evWho = [];
  function openEventSheet() {
    evWho = [];
    $("evWhat").value = "";
    $("evAllDay").checked = false;
    $("evTimeRow").hidden = false;
    $("evError").textContent = "";
    $("evSave").disabled = false;
    $("evSave").textContent = "Save to calendar";
    // default date: the day being looked at, or today if it's on screen
    var today = startOfDay(new Date()), d;
    if (state.view === "day") d = state.anchor;
    else if (state.view === "week") { var ws = startOfWeek(state.anchor); d = sameDay(ws, startOfWeek(today)) ? today : ws; }
    else { var ms = startOfMonth(state.anchor); d = ms.getTime() === startOfMonth(today).getTime() ? today : ms; }
    $("evDate").value = ymd(d);
    renderWho();
    $("evSheet").hidden = false;
  }
  function closeEventSheet() { $("evSheet").hidden = true; }
  function sheetOpen() { var s = $("evSheet"); return !!s && !s.hidden; }

  function renderWho() {
    var box = $("evWho");
    box.innerHTML = "";
    PEOPLE.concat([FAMILY]).forEach(function (p) {
      var on = p === FAMILY ? evWho.length === 0 : evWho.indexOf(p) > -1;
      var b = el("button", "chip");
      b.type = "button";
      b.style.background = p.color;
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.innerHTML = '<span class="initial" style="color:' + p.strong + '">' + esc(p.name.charAt(0)) + "</span>" + esc(p.name);
      b.addEventListener("click", function () {
        if (p === FAMILY) evWho = [];
        else if (evWho.indexOf(p) > -1) evWho = evWho.filter(function (x) { return x !== p; });
        else evWho = evWho.concat([p]);
        renderWho();
      });
      box.appendChild(b);
    });
  }

  function saveEvent(e) {
    e.preventDefault();
    var what = $("evWhat").value.trim(), date = $("evDate").value, allDay = $("evAllDay").checked;
    var time = $("evTime").value || "09:00", minutes = +$("evLen").value || 60;
    if (!what) { $("evError").textContent = "Type what the event is."; return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { $("evError").textContent = "Pick a date."; return; }
    var ordered = PEOPLE.filter(function (p) { return evWho.indexOf(p) > -1; });
    var title = ordered.length ? ordered.map(function (p) { return p.name; }).join(", ") + ": " + what : what;

    var raw = { id: "new-" + Date.now(), title: title, allDay: allDay };
    if (allDay) { raw.start = date; raw.end = ymd(addDays(parseYmd(date), 1)); }
    else {
      var t = time.split(":"), s = parseYmd(date); s.setHours(+t[0], +t[1], 0, 0);
      raw.start = s.toISOString(); raw.end = new Date(s.getTime() + minutes * 60000).toISOString();
    }
    function done() {
      state.events.push(tagEvent(raw));
      state.anchor = parseYmd(date);
      closeEventSheet();
      render();
    }
    if (DEMO) { done(); return; }
    $("evSave").disabled = true;
    $("evSave").textContent = "Saving…";
    apiPost({ action: "addEvent", title: title, date: date, allDay: allDay, time: time, minutes: minutes })
      .then(function () { done(); state.loaded = null; setTimeout(function () { load(true); }, 1500); })
      .catch(function (err) {
        if (err.message === "locked") { closeEventSheet(); return; }
        $("evSave").disabled = false;
        $("evSave").textContent = "Save to calendar";
        $("evError").textContent = "Couldn't save it. Check the internet and try again.";
      });
  }

  // ---------- sample data for demo mode ----------
  function demoLoad() {
    if (state.events.length) return;
    var mon = startOfWeek(new Date());
    function at(dayOffset, h, m, mins, title) {
      var s = addDays(mon, dayOffset); s.setHours(h, m, 0, 0);
      return { id: title + dayOffset, title: title, start: s.toISOString(), end: new Date(s.getTime() + mins * 60000).toISOString() };
    }
    function allDay(dayOffset, title) { var s = addDays(mon, dayOffset); return { id: title, title: title, allDay: true, start: ymd(s), end: ymd(addDays(s, 1)) }; }
    var raw = [
      allDay(0, "Back to school"),
      at(0, 6, 0, 60, "Lee: Gym"), at(0, 15, 30, 45, "Luka: Swim lessons"),
      at(1, 16, 0, 90, "Luka: Basketball training"), at(1, 16, 45, 60, "Ava: Dance"), at(1, 19, 0, 120, "Lisa: Book club"),
      at(2, 15, 30, 30, "Ava: Piano"), at(2, 18, 0, 15, "Bin night"),
      at(3, 16, 0, 90, "Luka: Basketball training"), at(3, 17, 30, 90, "Lee: Footy"),
      at(4, 15, 15, 30, "Ava: Library day"), at(4, 17, 30, 120, "Pizza night"),
      at(5, 8, 0, 60, "Luka: Basketball game"), at(5, 10, 0, 120, "Ava: Birthday party"), at(5, 14, 0, 60, "Ava, Luka: Swimming"),
      at(6, 9, 0, 180, "Beach morning"), at(6, 15, 0, 60, "Lisa: Grocery shop"),
      at(8, 16, 45, 60, "Ava: Dance"), at(8, 16, 0, 90, "Luka: Basketball training"), at(12, 18, 30, 180, "Christmas party")
    ];
    state.events = raw.map(tagEvent);
    var n = 0; function it(t, d) { return { id: "d" + (n++), text: t, done: !!d }; }
    state.lists = {
      Ava: [it("Pack dance bag"), it("Reading log", true)],
      Luka: [it("Wash basketball uniform"), it("Feed the dog")],
      Lee: [it("Mow the lawn")],
      Lisa: [it("Book school photos")],
      Shopping: [it("Milk"), it("Bread"), it("Bananas"), it("Lunchbox snacks"), it("Sunscreen", true)]
    };
  }

  // ---------- lock screen ----------
  function showLock(msg) { $("lock").hidden = false; $("lockError").textContent = msg || ""; setTimeout(function () { $("lockInput").focus(); }, 50); }
  function hideLock() { $("lock").hidden = true; }

  // ---------- navigation ----------
  function setView(v) { state.view = v; store(VIEW_STORE, v); load(); }
  function shift(dir) {
    if (state.view === "day") state.anchor = addDays(state.anchor, dir);
    else if (state.view === "month") state.anchor = new Date(state.anchor.getFullYear(), state.anchor.getMonth() + dir, 1);
    else state.anchor = addDays(state.anchor, 7 * dir);
    load();
  }
  function goToday() { state.anchor = startOfDay(new Date()); load(); }

  // ---------- keep the screen awake (iPadOS 16.4+) ----------
  var wakeLock = null;
  function keepAwake() {
    if (!("wakeLock" in navigator) || document.visibilityState !== "visible") return;
    navigator.wakeLock.request("screen").then(function (l) { wakeLock = l; }).catch(function () {});
  }

  // ---------- events ----------
  function wire() {
    document.querySelectorAll(".views button").forEach(function (b) { b.addEventListener("click", function () { setView(b.dataset.view); }); });
    $("prev").addEventListener("click", function () { shift(-1); });
    $("next").addEventListener("click", function () { shift(1); });
    $("todayBtn").addEventListener("click", goToday);
    if ($("addEventBtn") && $("evSheet")) {   // only if index.html has the Add event parts
      $("addEventBtn").addEventListener("click", openEventSheet);
      $("evClose").addEventListener("click", closeEventSheet);
      $("evSheet").addEventListener("click", function (e) { if (e.target === $("evSheet")) closeEventSheet(); });
      $("evAllDay").addEventListener("change", function () { $("evTimeRow").hidden = $("evAllDay").checked; });
      $("evForm").addEventListener("submit", saveEvent);
    }

    document.addEventListener("change", function (e) {
      var t = e.target;
      if (t.matches && t.matches('.item input[type="checkbox"]')) toggleItem(t.dataset.list, t.dataset.id, t.checked);
    });
    document.addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest("[data-add]");
      if (b) { state.adding = state.adding === b.dataset.add ? null : b.dataset.add; renderLists(); }
    });
    document.addEventListener("submit", function (e) {
      var f = e.target;
      if (f.classList.contains("add-row")) { e.preventDefault(); addItem(f.dataset.list, f.querySelector("input").value); }
    });
    $("lockForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var v = $("lockInput").value.trim();
      if (!v) return;
      store(KEY_STORE, v);
      $("lockError").textContent = "Checking…";
      state.loaded = null;
      load(true);
    });

    // pull down from the top to refresh (works on phones, iPads and Home Screen app)
    var ptr = el("div", "ptr", '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/></svg><span>Pull to refresh</span>');
    ptr.setAttribute("aria-hidden", "true");
    document.body.appendChild(ptr);
    var py = null, pdy = 0, PULL = 80;
    function scrolledInside(t) {
      for (var n = t; n && n !== document.body; n = n.parentNode) { if (n.scrollTop > 0) return true; }
      return (window.scrollY || document.documentElement.scrollTop) > 0;
    }
    document.addEventListener("touchstart", function (e) {
      if (e.touches.length !== 1 || !$("lock").hidden || sheetOpen() || scrolledInside(e.target)) { py = null; return; }
      py = e.touches[0].clientY; pdy = 0;
    }, { passive: true });
    document.addEventListener("touchmove", function (e) {
      if (py === null) return;
      pdy = Math.max(0, e.touches[0].clientY - py);
      if (pdy < 10) return;
      var d = Math.min(pdy, PULL * 1.5);
      ptr.style.transform = "translate(-50%," + (d * 0.6 - 50) + "px)";
      ptr.style.opacity = Math.min(1, d / PULL);
      ptr.classList.toggle("ready", pdy > PULL);
      ptr.querySelector("span").textContent = pdy > PULL ? "Let go to refresh" : "Pull to refresh";
    }, { passive: true });
    document.addEventListener("touchend", function () {
      if (py === null) return;
      var go = pdy > PULL;
      py = null;
      if (!go) { ptr.style.transform = ""; ptr.style.opacity = ""; ptr.classList.remove("ready"); return; }
      ptr.classList.add("spinning");
      ptr.querySelector("span").textContent = "Refreshing…";
      ptr.style.transform = "translate(-50%,10px)";
      var done = function () { setTimeout(function () { ptr.classList.remove("spinning", "ready"); ptr.style.transform = ""; ptr.style.opacity = ""; }, 300); };
      (DEMO ? Promise.resolve() : load(true)).then(done, done);
    }, { passive: true });

    // swipe left/right on the calendar
    var sx = 0, sy = 0;
    $("cal").addEventListener("touchstart", function (e) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
    $("cal").addEventListener("touchend", function (e) {
      var dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 70 && Math.abs(dy) < 50) shift(dx < 0 ? 1 : -1);
    }, { passive: true });

    // drift back to this week after a few quiet minutes
    var idle;
    function poke() {
      clearTimeout(idle);
      idle = setTimeout(function () {
        if (state.adding || sheetOpen()) return;
        state.filter = null; state.view = store(VIEW_STORE) === "day" ? "day" : "week";
        state.anchor = startOfDay(new Date()); load();
      }, IDLE_RESET_MS);
    }
    ["touchstart", "pointerdown", "keydown"].forEach(function (ev) { document.addEventListener(ev, poke, { passive: true }); });
    poke();

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") { renderClock(); keepAwake(); load(true); }
    });
    document.addEventListener("click", keepAwake, { once: true });
  }

  // ---------- start ----------
  var saved = store(VIEW_STORE);
  if (saved === "day" || saved === "week" || saved === "month") state.view = saved;
  if (window.matchMedia && window.matchMedia("(max-width: 820px)").matches && !saved) state.view = "week";

  wire();
  renderClock();
  if (!DEMO && store(KEY_STORE)) loadCache();   // instant first screen from last visit
  load(true);
  keepAwake();

  var lastDay = startOfDay(new Date());
  setInterval(function () {
    renderClock();
    var today = startOfDay(new Date());
    if (today.getTime() !== lastDay.getTime()) {          // midnight: roll over
      if (sameDay(state.anchor, lastDay)) state.anchor = today;
      lastDay = today;
      load(true);
    }
  }, 15000);
  setInterval(function () { if (!state.adding && !sheetOpen()) load(true); }, (CFG.refreshMinutes || 5) * 60000);
})();
