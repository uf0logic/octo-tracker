/* =====================================================================
   FastPet — app.js
   Vanilla JS, no framework, no build step.

   Architecture:
     - STRINGS        : all user-facing copy (single place for future i18n)
     - Store          : tiny localStorage wrapper (versioned schema)
     - FastingTracker : core state machine (eating / fasting), meal log,
                        timer rendering, notifications
     - Plant          : gamification (health, leaves, wilt, water drop)
     - UI             : DOM wiring, panels, history view, A2HS prompt

   State machine:
     idle/fasting  --[Start Eating]-->  eating
     eating        --[Finish Eating]-->  fasting (food panel first)

   Fast target selection (auto):
     - after the FIRST meal of the day  -> short fast (default 8h)
     - after any LATER meal             -> long fast  (default 16h)
   ===================================================================== */

(() => {
  "use strict";

  /* ---------------------------------------------------------------
     Debug flag — set to true to see verbose logs in the console.
     --------------------------------------------------------------- */
  const DEBUG = false;
  const log = (...args) => {
    if (DEBUG) console.log("[FastPet]", ...args);
  };

  /* ===============================================================
     STRINGS — keep all copy here for easy future localisation.
     =============================================================== */
  const STRINGS = {
    appName: "FastPet",

    // Action button
    startEating: "Start Eating",
    finishEating: "Finish Eating & Start Fast",

    // Timer states
    stateReady: "Ready when you are",
    stateEating: "Eating window",
    stateFasting: "Fasting",
    stateComplete: "Fast complete",

    targetEatingHint: "Eat gently, no rush",
    targetFastingPrefix: "Target: ",
    targetDonePrefix: "Goal reached — extra ",
    targetOverBy: " over",

    // Snackbar / undo
    mealLogged: "Eating started",
    fastStarted: "Fast started",
    undo: "Undo",

    // Food panel
    foodSaved: "Saved",
    foodSkip: "Skip",
    foodSave: "Save",

    // Plant moods (by health band)
    moodThriving: "Thriving. Look at you go.",
    moodHappy: "Growing nicely.",
    moodOkay: "Steady and green.",
    moodSprout: "A new sprout.",
    moodWilting: "A little droopy. A good fast will help.",
    moodWatered: "Watered. Thank you.",
    moodGrew: "A new leaf unfurled!",

    // Notifications
    notifTitle: "FastPet",
    notifAlmost: "Almost there — 5 minutes left on your fast.",
    notifDone: "Fast complete. Whenever you are ready to eat.",
    notifBlocked: "Reminders are blocked in your browser settings.",

    // History
    today: "Today",
    yesterday: "Yesterday",
    noMeals: "No meals logged this day.",
    firstMeal: "First meal",
    secondMeal: "Later meal",
    precededBy: "after ",
    fastOf: " fast",
    ateNothingYet: "Eating now…",

    // A2HS
    a2hsAdded: "Nice — find FastPet on your home screen.",

    // Clear data
    confirmClear:
      "Clear all FastPet data on this device? This cannot be undone.",
  };

  /* ===============================================================
     Constants
     =============================================================== */
  const HOUR = 60 * 60 * 1000;
  const MIN = 60 * 1000;
  const ON_TARGET_WINDOW = 30 * MIN; // ±30 min counts as "on target"
  const REMIND_BEFORE = 5 * MIN; // notify 5 min before target
  const UNDO_MS = 10 * 1000; // undo link lifetime
  const RING_CIRC = 678.58; // 2πr for r=108 (matches CSS)
  const A2HS_AFTER = 3; // successful fasts before prompt

  const DEFAULTS = {
    shortHours: 8,
    longHours: 16,
    theme: "dark",
    notify: false,
  };

  /* ===============================================================
     Store — localStorage wrapper with a single namespaced key.
     =============================================================== */
  const Store = {
    KEY: "fastpet.v1",

    _data: null,

    load() {
      if (this._data) return this._data;
      let parsed = null;
      try {
        parsed = JSON.parse(localStorage.getItem(this.KEY) || "null");
      } catch (err) {
        log("store parse failed", err);
      }
      this._data = Object.assign(
        {
          meals: [], // [{ id, ts, order, fastBeforeMs, fastTargetMs, outcome, note }]
          health: 15, // 0..100 — starts just under wilt: one slightly droopy leaf
          leaves: 1, // current leaf count
          session: null, // { mode:'eating'|'fasting', startTs, targetMs, mealOrder }
          settings: Object.assign({}, DEFAULTS),
          successCount: 0, // completed fasts (for A2HS gating)
          a2hsShown: false,
        },
        parsed || {},
      );
      // make sure settings always has every key
      this._data.settings = Object.assign({}, DEFAULTS, this._data.settings);
      return this._data;
    },

    save() {
      try {
        localStorage.setItem(this.KEY, JSON.stringify(this._data));
      } catch (err) {
        log("store save failed", err);
      }
    },

    clear() {
      localStorage.removeItem(this.KEY);
      this._data = null;
    },
  };

  /* ===============================================================
     Small helpers
     =============================================================== */
  const $ = (sel, root = document) => root.querySelector(sel);

  const pad = (n) => String(n).padStart(2, "0");

  /** Format a duration in ms as H:MM:SS (or MM:SS under an hour). */
  const fmtClock = (ms) => {
    ms = Math.max(0, Math.round(ms));
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  };

  /** Human-friendly duration like "8h" or "7h 40m". */
  const fmtDuration = (ms) => {
    const totalMin = Math.round(ms / MIN);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    if (h && m) return `${h}h ${m}m`;
    if (h) return `${h}h`;
    return `${m}m`;
  };

  const fmtTime = (ts) =>
    new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  /** Local YYYY-MM-DD key for grouping meals by day. */
  const dayKey = (ts) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  const startOfDay = (ts) => {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };

  /* ===============================================================
     PLANT — gamification layer.
     Owns plant health, leaf rendering, wilt + water animations.
     =============================================================== */
  class Plant {
    constructor(data) {
      this.data = data;
      this.svgLeaves = $("#plant-leaves");
      this.svgRoot = $("#plant");
      this.stem = $("#plant-stem");
      this.mood = $("#plant-mood");
      this.drop = $("#water-drop");

      // Leaf placements relative to the stem (x,y, rotation, mirrored).
      // Index 0 is the lowest leaf; higher indices climb the stem.
      this.slots = [
        { x: 100, y: 168, rot: -38, dir: -1 },
        { x: 100, y: 156, rot: 38, dir: 1 },
        { x: 100, y: 146, rot: -34, dir: -1 },
        { x: 100, y: 135, rot: 34, dir: 1 },
        { x: 100, y: 126, rot: -28, dir: -1 },
        { x: 100, y: 118, rot: 0, dir: 1 },
      ];
    }

    /** Leaves derived from health: floor(health/20)+1, clamped 1..6. */
    static leafCountFor(health) {
      return Math.max(1, Math.min(6, Math.floor(health / 20) + 1));
    }

    /** Build an SVG path for a single leaf at a slot. */
    _leafPath(slot) {
      const { x, y, dir } = slot;
      // A simple almond/leaf shape pointing up-and-out.
      const tipX = x + dir * 34;
      const tipY = y - 26;
      const c1x = x + dir * 6;
      const c1y = y - 26;
      const c2x = x + dir * 30;
      const c2y = y - 2;
      return (
        `M ${x} ${y} C ${c1x} ${c1y} ${tipX} ${tipY - 6} ${tipX} ${tipY} ` +
        `C ${c2x} ${c2y} ${x + dir * 4} ${y + 2} ${x} ${y} Z`
      );
    }

    /**
     * Render leaves to match the stored leaf count.
     * @param {number} newLeaves how many freshly-grown leaves to animate
     */
    render(newLeaves = 0) {
      const target = this.data.leaves;
      const wilted = this.data.health < 20;
      this.svgRoot.classList.toggle("is-wilted", wilted);

      // Rebuild leaves from scratch (cheap; max 6 nodes).
      this.svgLeaves.innerHTML = "";
      for (let i = 0; i < target; i++) {
        const slot = this.slots[i];
        const path = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "path",
        );
        path.setAttribute("d", this._leafPath(slot));
        path.setAttribute("class", "leaf");
        // The newest `newLeaves` leaves get the unfurl animation.
        if (i >= target - newLeaves) path.classList.add("is-new");
        // Gentle outward tilt used by the grow/wilt keyframes so leaves
        // droop in their own direction rather than all the same way.
        path.style.setProperty("--leaf-rot", `${slot.dir * 8}deg`);
        this.svgLeaves.appendChild(path);
      }
      this.updateMood();
      log("plant render", {
        health: this.data.health,
        leaves: target,
        newLeaves,
      });
    }

    updateMood(custom) {
      if (custom) {
        this.mood.textContent = custom;
        return;
      }
      const h = this.data.health;
      let msg = STRINGS.moodOkay;
      if (h < 20) msg = STRINGS.moodWilting;
      else if (h < 40) msg = STRINGS.moodSprout;
      else if (h < 70) msg = STRINGS.moodOkay;
      else if (h < 90) msg = STRINGS.moodHappy;
      else msg = STRINGS.moodThriving;
      this.mood.textContent = msg;
    }

    /** Splash a water drop (used on a good fast). */
    water() {
      this.drop.classList.remove("is-dropping");
      // force reflow so the animation can replay
      void this.drop.getBoundingClientRect();
      this.drop.classList.add("is-dropping");
      this.updateMood(STRINGS.moodWatered);
    }

    /**
     * Apply a health delta and re-render, growing leaves if the band
     * increased. Returns { grew:boolean, delta }.
     */
    applyDelta(delta) {
      const before = this.data.health;
      const beforeLeaves = this.data.leaves;
      this.data.health = Math.max(0, Math.min(100, before + delta));
      const targetLeaves = Plant.leafCountFor(this.data.health);
      const grew = targetLeaves > beforeLeaves;
      this.data.leaves = targetLeaves;
      Store.save();

      this.render(grew ? targetLeaves - beforeLeaves : 0);
      if (delta > 0) this.water();
      if (grew) setTimeout(() => this.updateMood(STRINGS.moodGrew), 700);
      return { grew, delta };
    }
  }

  /* ===============================================================
     FASTING TRACKER — core state machine + timer.
     =============================================================== */
  class FastingTracker {
    constructor(data, plant) {
      this.data = data;
      this.plant = plant;

      // cached DOM
      this.stage = $(".timer-stage");
      this.ring = $("#ring-progress");
      this.stateEl = $("#timer-state");
      this.clockEl = $("#timer-clock");
      this.targetEl = $("#timer-target");
      this.actionBtn = $("#btn-action");
      this.actionLabel = $("#action-label");

      this._tickHandle = null;
      this._reminded = false; // guards the single 5-min notification

      this.ring.style.strokeDasharray = String(RING_CIRC);
    }

    get session() {
      return this.data.session;
    }

    /** Count how many meals were logged on the same calendar day as ts. */
    mealsOnDay(ts) {
      const key = dayKey(ts);
      return this.data.meals.filter((m) => dayKey(m.ts) === key).length;
    }

    /* ---- State transitions ------------------------------------- */

    /** Begin an eating window (count-up). */
    startEating() {
      const now = Date.now();
      this.data.session = {
        mode: "eating",
        startTs: now,
        targetMs: 0,
        mealOrder: 0,
      };
      this._reminded = false;
      Store.save();
      this.render();
      UI.snackbar(STRINGS.mealLogged, () => this.undoStartEating());
      log("startEating", this.data.session);
    }

    undoStartEating() {
      this.data.session = null;
      Store.save();
      this.render();
    }

    /**
     * Finish eating: record a meal, pick the next fast target, and start
     * fasting. Called after the food panel resolves (save or skip).
     * @param {string} note optional food note
     */
    finishEating(note = "") {
      const now = Date.now();
      const eatStart = this.session ? this.session.startTs : now;

      // The meal's "order" is its position within today (1 = first meal).
      const order = this.mealsOnDay(now) + 1;

      // Auto target: first meal -> short fast, otherwise -> long fast.
      const hrs =
        order <= 1
          ? this.data.settings.shortHours
          : this.data.settings.longHours;
      const targetMs = hrs * HOUR;

      // The fast that *preceded* this meal (if we were fasting before).
      const prevFastMs = this._lastFastDurationBefore(eatStart);

      const meal = {
        id: `m${now}`,
        ts: now,
        order,
        eatStartTs: eatStart,
        fastBeforeMs: prevFastMs,
        fastTargetMs: targetMs,
        note: note.trim(),
      };
      this.data.meals.push(meal);

      // Start the new fast.
      this.data.session = {
        mode: "fasting",
        startTs: now,
        targetMs,
        mealOrder: order,
      };
      this._reminded = false;
      Store.save();

      this.render();
      UI.snackbar(STRINGS.fastStarted, () => this.undoFinishEating(meal.id));
      UI.refreshHistory();
      log("finishEating", meal);
    }

    undoFinishEating(mealId) {
      // remove the meal and return to the eating window we came from
      const idx = this.data.meals.findIndex((m) => m.id === mealId);
      let eatStart = Date.now();
      if (idx !== -1) {
        eatStart = this.data.meals[idx].eatStartTs || eatStart;
        this.data.meals.splice(idx, 1);
      }
      this.data.session = {
        mode: "eating",
        startTs: eatStart,
        targetMs: 0,
        mealOrder: 0,
      };
      Store.save();
      this.render();
      UI.refreshHistory();
    }

    /**
     * When the user starts eating again, evaluate the fast that just ended
     * and reward/penalise the plant accordingly.
     */
    evaluateFastOnBreak() {
      if (!this.session || this.session.mode !== "fasting") return;
      const elapsed = Date.now() - this.session.startTs;
      const target = this.session.targetMs;
      const ratio = target > 0 ? elapsed / target : 1;

      let delta = 0;
      let outcome = "short"; // 'hit' | 'partial' | 'short'
      if (Math.abs(elapsed - target) <= ON_TARGET_WINDOW || elapsed >= target) {
        delta = 10;
        outcome = "hit";
      } else if (ratio > 0.7) {
        delta = 5;
        outcome = "partial";
      } else if (ratio < 0.5) {
        delta = -10;
        outcome = "broke";
      } else {
        // between 50% and 70%: neutral, gentle — no penalty.
        delta = 0;
        outcome = "partial";
      }

      // Record outcome on the most recent meal that opened this fast.
      const last = this.data.meals[this.data.meals.length - 1];
      if (last) last.outcome = outcome;

      if (outcome === "hit" || outcome === "partial") {
        this.data.successCount += 1;
      }
      Store.save();

      if (delta !== 0) this.plant.applyDelta(delta);
      else this.plant.render(0);

      log("evaluateFastOnBreak", { elapsed, target, ratio, delta, outcome });

      UI.maybeShowA2HS();
    }

    /** Duration of the fast in progress right before `ts`, if any. */
    _lastFastDurationBefore(ts) {
      if (this.session && this.session.mode === "fasting") {
        return Math.max(0, ts - this.session.startTs);
      }
      return null;
    }

    /* ---- Rendering --------------------------------------------- */

    /** Primary entry point: paint the whole timer + button for state. */
    render() {
      const s = this.session;
      this.stage.classList.remove("is-eating", "is-fasting", "is-overdue");

      if (!s) {
        // Idle / ready
        this.actionLabel.textContent = STRINGS.startEating;
        this.actionBtn.classList.remove("is-eating");
        this.actionBtn.classList.add("is-start");
        this.stateEl.textContent = STRINGS.stateReady;
        this.clockEl.textContent = "00:00:00";
        this.targetEl.textContent = "";
        this._setRing(0);
      } else if (s.mode === "eating") {
        this.actionLabel.textContent = STRINGS.finishEating;
        this.actionBtn.classList.add("is-eating");
        this.actionBtn.classList.remove("is-start");
        this.stage.classList.add("is-eating");
        this.stateEl.textContent = STRINGS.stateEating;
        this.targetEl.textContent = STRINGS.targetEatingHint;
      } else if (s.mode === "fasting") {
        this.actionLabel.textContent = STRINGS.startEating;
        this.actionBtn.classList.remove("is-eating");
        this.actionBtn.classList.add("is-start");
        this.stage.classList.add("is-fasting");
        this.stateEl.textContent = STRINGS.stateFasting;
      }

      this._tick(); // paint immediately
      this._startTicking();
    }

    _startTicking() {
      if (this._tickHandle) return;
      this._tickHandle = setInterval(() => this._tick(), 1000);
    }

    _stopTicking() {
      clearInterval(this._tickHandle);
      this._tickHandle = null;
    }

    _setRing(fraction) {
      const clamped = Math.max(0, Math.min(1, fraction));
      this.ring.style.strokeDashoffset = String(RING_CIRC * (1 - clamped));
    }

    /** One-second update of clock + ring + reminder check. */
    _tick() {
      const s = this.session;
      if (!s) {
        this._stopTicking();
        return;
      }

      const now = Date.now();
      const elapsed = now - s.startTs;

      if (s.mode === "eating") {
        // Count up; ring slowly fills over a nominal 1h eating window.
        this.clockEl.textContent = fmtClock(elapsed);
        this._setRing(Math.min(1, elapsed / HOUR));
        return;
      }

      // Fasting: count DOWN to target, then count up as "extra".
      const remaining = s.targetMs - elapsed;
      if (remaining > 0) {
        this.clockEl.textContent = fmtClock(remaining);
        this.targetEl.textContent =
          STRINGS.targetFastingPrefix + fmtDuration(s.targetMs);
        this._setRing(elapsed / s.targetMs);

        // Gentle single reminder 5 minutes before target.
        if (!this._reminded && remaining <= REMIND_BEFORE) {
          this._reminded = true;
          Notify.send(STRINGS.notifAlmost);
        }
      } else {
        // Target reached — celebrate, keep counting the bonus time.
        this.stage.classList.add("is-overdue");
        this.stateEl.textContent = STRINGS.stateComplete;
        this.clockEl.textContent = fmtClock(-remaining);
        this.targetEl.textContent =
          STRINGS.targetDonePrefix + fmtDuration(-remaining);
        this._setRing(1);

        if (!this._reminded || !s._doneNotified) {
          s._doneNotified = true;
          Notify.send(STRINGS.notifDone);
        }
      }
    }
  }

  /* ===============================================================
     NOTIFICATIONS — gentle, opt-in, never spammy.
     =============================================================== */
  const Notify = {
    enabled() {
      return (
        "Notification" in window &&
        Notification.permission === "granted" &&
        Store.load().settings.notify
      );
    },

    async request() {
      if (!("Notification" in window)) return false;
      if (Notification.permission === "granted") return true;
      if (Notification.permission === "denied") {
        UI.toast(STRINGS.notifBlocked);
        return false;
      }
      const res = await Notification.requestPermission();
      return res === "granted";
    },

    send(body) {
      if (!this.enabled()) return;
      try {
        // Prefer the SW registration so it works when the page is hidden.
        if (navigator.serviceWorker && navigator.serviceWorker.ready) {
          navigator.serviceWorker.ready.then((reg) => {
            reg
              .showNotification(STRINGS.notifTitle, {
                body,
                icon: "./icons/icon-192.png",
                badge: "./icons/icon-192.png",
                tag: "fastpet-fast",
                renotify: false,
              })
              .catch(() => new Notification(STRINGS.notifTitle, { body }));
          });
        } else {
          new Notification(STRINGS.notifTitle, { body });
        }
        log("notify", body);
      } catch (err) {
        log("notify failed", err);
      }
    },
  };

  /* ===============================================================
     UI — DOM wiring, panels, history, A2HS, theme.
     =============================================================== */
  const UI = {
    data: null,
    tracker: null,
    plant: null,

    historyOffset: 0, // 0 = today, 1 = yesterday, ...
    pendingFood: false, // food panel currently waiting on save/skip
    snackTimer: null,
    deferredPrompt: null, // captured beforeinstallprompt event

    init() {
      this.data = Store.load();
      this.plant = new Plant(this.data);
      this.tracker = new FastingTracker(this.data, this.plant);

      this.applyTheme(this.data.settings.theme);
      this.syncSettingsUI();

      this.plant.render(0);
      this.tracker.render();

      this.bind();
      this.refreshHistory();
      registerServiceWorker();
      log("init complete", this.data);
    },

    /* ---- Event wiring ------------------------------------------ */
    bind() {
      // Primary action
      $("#btn-action").addEventListener("click", () => this.onAction());

      // Undo
      $("#btn-undo").addEventListener("click", () => this.onUndo());

      // History view
      $("#btn-history").addEventListener("click", () => this.showHistory(true));
      $("#btn-history-back").addEventListener("click", () =>
        this.showHistory(false),
      );
      $("#btn-day-prev").addEventListener("click", () => this.stepDay(1));
      $("#btn-day-next").addEventListener("click", () => this.stepDay(-1));

      // Settings
      $("#btn-settings").addEventListener("click", () => this.openSettings());
      $("#btn-settings-close").addEventListener("click", () =>
        this.closeSettings(),
      );
      $("#settings-scrim").addEventListener("click", () =>
        this.closeSettings(),
      );
      $("#toggle-theme").addEventListener("change", (e) =>
        this.applyTheme(e.target.checked ? "light" : "dark", true),
      );
      $("#toggle-notify").addEventListener("change", (e) =>
        this.onToggleNotify(e),
      );
      document
        .querySelectorAll(".step-btn")
        .forEach((btn) =>
          btn.addEventListener("click", () => this.onStep(btn)),
        );
      $("#btn-clear-data").addEventListener("click", () => this.onClearData());

      // --- CALORIE TRACKER MODULE STARTS HERE ---
      // Food notes panel — both buttons start the fast immediately.
      $("#btn-food-save").addEventListener("click", () =>
        this.resolveFood(true),
      );
      $("#btn-food-skip").addEventListener("click", () =>
        this.resolveFood(false),
      );
      // Tapping the scrim outside the panel is treated as "skip".
      $("#food-scrim").addEventListener("click", () => this.resolveFood(false));
      // --- CALORIE TRACKER MODULE ENDS HERE ---

      // Note popover
      $("#btn-note-close").addEventListener("click", () => this.hideNote());
      $("#note-pop").addEventListener("click", (e) => {
        if (e.target.id === "note-pop") this.hideNote();
      });

      // A2HS prompt
      $("#btn-a2hs-install").addEventListener("click", () =>
        this.installA2HS(),
      );
      $("#btn-a2hs-dismiss").addEventListener("click", () =>
        this.dismissA2HS(),
      );
      window.addEventListener("beforeinstallprompt", (e) => {
        e.preventDefault();
        this.deferredPrompt = e;
        log("beforeinstallprompt captured");
      });
      window.addEventListener("appinstalled", () => {
        this.toast(STRINGS.a2hsAdded);
        this.hideA2HS();
      });

      // Re-sync the timer when returning to the tab (clocks drift while hidden).
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) this.tracker.render();
      });

      // Escape closes any open panel.
      document.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        if (!$("#food-panel").hidden) this.resolveFood(false);
        else if (!$("#settings-panel").hidden) this.closeSettings();
        else if (!$("#note-pop").hidden) this.hideNote();
      });
    },

    /* ---- Primary action: the heart of the state machine -------- */
    onAction() {
      this.pulse($("#btn-action"));
      const s = this.tracker.session;

      if (!s || s.mode === "fasting") {
        // Starting to eat. If a fast was running, score it first.
        this.tracker.evaluateFastOnBreak();
        this.tracker.startEating();
      } else if (s.mode === "eating") {
        // Finishing eating -> show the (skippable) food panel.
        this.openFood();
      }
    },

    onUndo() {
      if (this._undoFn) this._undoFn();
      this.hideSnackbar();
    },

    /* ---- Snackbar / undo --------------------------------------- */
    snackbar(text, undoFn) {
      const bar = $("#snackbar");
      $("#snackbar-text").textContent = text;
      this._undoFn = undoFn || null;
      $("#btn-undo").style.display = undoFn ? "" : "none";
      bar.hidden = false;
      // allow display change to register before transitioning
      requestAnimationFrame(() => bar.classList.add("show"));
      clearTimeout(this.snackTimer);
      this.snackTimer = setTimeout(() => this.hideSnackbar(), UNDO_MS);
    },

    hideSnackbar() {
      const bar = $("#snackbar");
      bar.classList.remove("show");
      this._undoFn = null;
      clearTimeout(this.snackTimer);
      setTimeout(() => {
        bar.hidden = true;
      }, 260);
    },

    toast(text) {
      // Reuse the snackbar without an undo affordance.
      this.snackbar(text, null);
    },

    /* ---- Haptic-like visual pulse ------------------------------ */
    pulse(el) {
      el.classList.remove("pulse");
      void el.getBoundingClientRect();
      el.classList.add("pulse");
      // light haptic on supported devices
      if (navigator.vibrate) navigator.vibrate(12);
    },

    /* --- CALORIE TRACKER MODULE STARTS HERE --- */
    /* Food notes panel: open on "Finish Eating", resolve via Save/Skip. */
    openFood() {
      this.pendingFood = true;
      const input = $("#food-input");
      input.value = "";
      $("#food-scrim").hidden = false;
      $("#food-panel").hidden = false;
      // gentle focus, but never block: user can tap scrim/skip anytime
      setTimeout(() => input.focus({ preventScroll: true }), 120);
    },

    /**
     * Resolve the food panel. Both paths start the fast immediately.
     * @param {boolean} save whether to keep the typed note
     */
    resolveFood(save) {
      if (!this.pendingFood) return;
      this.pendingFood = false;
      const note = save ? $("#food-input").value : "";
      $("#food-panel").hidden = true;
      $("#food-scrim").hidden = true;

      // Hand off to the tracker, which records the meal + starts the fast.
      // NOTE: a future calorie engine can parse `note` here (or read the
      // saved meal record) to attach macros/calories — no UI change needed.
      this.tracker.finishEating(note);
    },
    /* --- CALORIE TRACKER MODULE ENDS HERE --- */

    /* ---- History view ------------------------------------------ */
    showHistory(show) {
      $("#view-home").hidden = show;
      $("#view-history").hidden = !show;
      // The single primary action belongs to the home screen only.
      $(".action-bar").style.display = show ? "none" : "";
      if (show) {
        this.historyOffset = 0;
        this.refreshHistory();
      }
    },

    stepDay(deltaOlder) {
      // deltaOlder: +1 = older (prev), -1 = newer (next)
      const next = this.historyOffset + deltaOlder;
      if (next < 0) return; // can't go into the future
      this.historyOffset = next;
      this.refreshHistory();
    },

    refreshHistory() {
      this.renderHeatmap();
      this.renderDayLog();
    },

    renderDayLog() {
      const list = $("#meal-list");
      const label = $("#day-label");
      const dayStart = startOfDay(Date.now()) - this.historyOffset * 24 * HOUR;
      const key = dayKey(dayStart);

      if (this.historyOffset === 0) label.textContent = STRINGS.today;
      else if (this.historyOffset === 1) label.textContent = STRINGS.yesterday;
      else
        label.textContent = new Date(dayStart).toLocaleDateString([], {
          weekday: "short",
          month: "short",
          day: "numeric",
        });

      const meals = this.data.meals
        .filter((m) => dayKey(m.ts) === key)
        .sort((a, b) => a.ts - b.ts);

      // disable "next" when already at today
      $("#btn-day-next").disabled = this.historyOffset === 0;
      $("#btn-day-next").style.opacity = this.historyOffset === 0 ? 0.3 : 1;

      list.innerHTML = "";
      if (meals.length === 0) {
        const li = document.createElement("li");
        li.className = "meal-empty";
        li.textContent = STRINGS.noMeals;
        list.appendChild(li);
        return;
      }

      meals.forEach((m) => list.appendChild(this.mealItem(m)));
    },

    mealItem(m) {
      const li = document.createElement("li");
      li.className = "meal-item";

      const dot = document.createElement("span");
      dot.className = "meal-dot" + (m.order > 1 ? " is-second" : "");
      li.appendChild(dot);

      const main = document.createElement("div");
      main.className = "meal-main";

      const time = document.createElement("div");
      time.className = "meal-time";
      time.textContent = `${fmtTime(m.ts)} · ${m.order <= 1 ? STRINGS.firstMeal : STRINGS.secondMeal}`;
      main.appendChild(time);

      const sub = document.createElement("div");
      sub.className = "meal-sub";
      sub.textContent = m.fastBeforeMs
        ? `${STRINGS.precededBy}${fmtDuration(m.fastBeforeMs)}${STRINGS.fastOf}`
        : `${STRINGS.targetFastingPrefix}${fmtDuration(m.fastTargetMs)}`;
      main.appendChild(sub);

      li.appendChild(main);

      // Fork-and-knife icon only when a food note exists.
      if (m.note) {
        const noteBtn = document.createElement("button");
        noteBtn.className = "meal-note-btn";
        noteBtn.type = "button";
        noteBtn.setAttribute("aria-label", "View food note");
        noteBtn.innerHTML =
          '<svg viewBox="0 0 24 24" aria-hidden="true">' +
          '<path d="M6 3v7a2 2 0 0 0 2 2h0v9M8 3v6M5 3v6"/>' +
          '<path d="M17 3c-1.5 0-3 1.8-3 5s1.5 4 3 4v9"/></svg>';
        noteBtn.addEventListener("click", () => this.showNote(m.note));
        li.appendChild(noteBtn);
      }
      return li;
    },

    /** 7-day heatmap ending today: green = success, grey = miss. */
    renderHeatmap() {
      const wrap = $("#diary-heatmap");
      wrap.innerHTML = "";
      const todayStart = startOfDay(Date.now());

      for (let i = 6; i >= 0; i--) {
        const dStart = todayStart - i * 24 * HOUR;
        const key = dayKey(dStart);
        const dayMeals = this.data.meals.filter((m) => dayKey(m.ts) === key);
        const hits = dayMeals.filter(
          (m) => m.outcome === "hit" || m.outcome === "partial",
        ).length;
        const misses = dayMeals.filter((m) => m.outcome === "broke").length;

        const cell = document.createElement("div");
        cell.className = "heat-cell";
        if (i === 0) cell.classList.add("is-today");
        if (hits > 0) cell.classList.add("is-hit");
        else if (misses > 0) cell.classList.add("is-miss");

        cell.textContent = new Date(dStart)
          .toLocaleDateString([], { weekday: "short" })
          .charAt(0);
        cell.title = `${new Date(dStart).toLocaleDateString()} — ${hits} good, ${misses} missed`;
        wrap.appendChild(cell);
      }
    },

    /* ---- Note popover ------------------------------------------ */
    showNote(text) {
      $("#note-pop-text").textContent = text;
      $("#note-pop").hidden = false;
    },
    hideNote() {
      $("#note-pop").hidden = true;
    },

    /* ---- Settings ---------------------------------------------- */
    openSettings() {
      $("#settings-scrim").hidden = false;
      $("#settings-panel").hidden = false;
    },
    closeSettings() {
      $("#settings-panel").hidden = true;
      $("#settings-scrim").hidden = true;
    },

    syncSettingsUI() {
      const s = this.data.settings;
      $("#toggle-theme").checked = s.theme === "light";
      $("#toggle-notify").checked =
        !!s.notify &&
        (!("Notification" in window) || Notification.permission === "granted");
      $("#short-hours").textContent = s.shortHours;
      $("#long-hours").textContent = s.longHours;
    },

    applyTheme(theme, persist) {
      document.documentElement.setAttribute("data-theme", theme);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta)
        meta.setAttribute("content", theme === "light" ? "#f3f6f8" : "#0d141b");
      if (persist) {
        this.data.settings.theme = theme;
        Store.save();
      }
    },

    async onToggleNotify(e) {
      if (e.target.checked) {
        const ok = await Notify.request();
        e.target.checked = ok;
        this.data.settings.notify = ok;
      } else {
        this.data.settings.notify = false;
      }
      Store.save();
    },

    onStep(btn) {
      const stepper = btn.closest(".stepper");
      const which = stepper.dataset.target; // 'short' | 'long'
      const delta = Number(btn.dataset.step);
      const key = which === "short" ? "shortHours" : "longHours";
      const min = which === "short" ? 1 : 10;
      const max = which === "short" ? 12 : 23;
      const next = Math.max(
        min,
        Math.min(max, this.data.settings[key] + delta),
      );
      this.data.settings[key] = next;
      $(`#${which}-hours`).textContent = next;
      Store.save();

      // If we're currently fasting under this rule, update the live target.
      const s = this.tracker.session;
      if (s && s.mode === "fasting") {
        const isShort = s.mealOrder <= 1;
        if ((isShort && which === "short") || (!isShort && which === "long")) {
          s.targetMs = next * HOUR;
          Store.save();
          this.tracker.render();
        }
      }
    },

    onClearData() {
      if (!confirm(STRINGS.confirmClear)) return;
      Store.clear();
      // Hard reload to rebuild from defaults.
      location.reload();
    },

    /* ---- Add to Home Screen ------------------------------------ */
    maybeShowA2HS() {
      if (this.data.a2hsShown) return;
      if (this.data.successCount < A2HS_AFTER) return;
      // Only meaningful if not already installed as standalone.
      const standalone =
        window.matchMedia("(display-mode: standalone)").matches ||
        window.navigator.standalone === true;
      if (standalone) return;
      this.showA2HS();
    },

    showA2HS() {
      const el = $("#a2hs");
      el.hidden = false;
      requestAnimationFrame(() => el.classList.add("show"));
    },
    hideA2HS() {
      const el = $("#a2hs");
      el.classList.remove("show");
      setTimeout(() => {
        el.hidden = true;
      }, 300);
    },
    dismissA2HS() {
      this.data.a2hsShown = true;
      Store.save();
      this.hideA2HS();
    },
    async installA2HS() {
      this.data.a2hsShown = true;
      Store.save();
      if (this.deferredPrompt) {
        this.deferredPrompt.prompt();
        try {
          await this.deferredPrompt.userChoice;
        } catch (_) {}
        this.deferredPrompt = null;
      } else {
        // iOS / unsupported: gently explain the manual route.
        this.toast("Use your browser menu → “Add to Home Screen”.");
      }
      this.hideA2HS();
    },
  };

  /* ===============================================================
     Service worker registration.
     =============================================================== */
  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("./sw.js")
        .then((reg) => log("SW registered", reg.scope))
        .catch((err) => log("SW registration failed", err));
    });
  }

  /* ===============================================================
     Boot
     =============================================================== */
  document.addEventListener("DOMContentLoaded", () => UI.init());

  // Expose for debugging only when DEBUG is on.
  if (DEBUG) window.FastPet = { Store, UI, Plant, FastingTracker };
})();
