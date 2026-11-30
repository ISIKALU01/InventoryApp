// Save every page the user may open, with its data, right after sign-in, so
// the app works offline without first visiting each page by hand.
//
// public/sw.js already saves the pages themselves, but it only saves a page's
// data (API answers) once that page has asked for it. So after sign-in each
// allowed page is opened in a hidden frame (two at a time): it loads its data
// exactly as it would on screen, and the service worker keeps a copy. The
// frames are read-only (see background.js).
//
// Runs on sign-in, and when the app opens or the internet comes back if the
// last full save is over an hour old. Signing out stops it.
import { useSyncExternalStore } from "react";
import { ANY_USER_PATHS, HOME_PATHS, PAGE_PERMISSIONS, canAccessPath } from "../../utils/permissions";
import { BACKGROUND_NAME, isBackgroundCopy } from "./background";
import { offlineEnabled } from "./connection";

const LAST_RUN_KEY = "sellapad:offline-saved";
const STALE_AFTER_MS = 60 * 60_000;
const AT_ONCE = 2;

// A page counts as loaded once nothing has been in flight for QUIET_MS, and
// no sooner than MIN_MS after it opened (it first checks who's signed in,
// then loads its own data). MAX_MS caps a page that never settles.
const MIN_MS = 1500;
const QUIET_MS = 1000;
const MAX_MS = 30_000;

// Pages that need an id in the address, or aren't for signed-in work
const SKIP = ["/customerProfile"];

/** The pages this user may open, the start pages first */
export const pagesFor = (user) => {
  const all = [...HOME_PATHS, ...ANY_USER_PATHS, ...Object.keys(PAGE_PERMISSIONS)];
  return [...new Set(all)].filter((path) => !SKIP.includes(path) && canAccessPath(user, path));
};

// ---- State shown in the top bar ----------------------------------------------

let state = { running: false, done: 0, total: 0, savedAt: null };
const listeners = new Set();
const emit = (patch) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
};
const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** { running, done, total, savedAt } */
export const useOfflineSave = () =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => state
  );

const readLastRun = () => {
  try {
    return JSON.parse(localStorage.getItem(LAST_RUN_KEY)) || null;
  } catch {
    return null;
  }
};

const writeLastRun = (value) => {
  try {
    if (value) localStorage.setItem(LAST_RUN_KEY, JSON.stringify(value));
    else localStorage.removeItem(LAST_RUN_KEY);
  } catch {
    // Not remembered: the next app open saves again
  }
};

// ---- Opening a page in the background ------------------------------------------

let run = null; // { cancelled, frames: Set }

const loadInBackground = (path, current) =>
  new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.name = BACKGROUND_NAME;
    frame.src = path;
    frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true");
    frame.setAttribute("inert", "");
    // Desktop size so pages lay out (and load) as they do on the till
    frame.style.cssText =
      "position:fixed;left:-20000px;top:0;width:1280px;height:800px;border:0;visibility:hidden;pointer-events:none";

    const openedAt = Date.now();
    let quietSince = null;
    const finish = () => {
      clearInterval(timer);
      frame.remove();
      current.frames.delete(frame);
      resolve();
    };
    const timer = setInterval(() => {
      if (current.cancelled || Date.now() - openedAt > MAX_MS) return finish();
      let win;
      try {
        win = frame.contentWindow;
        if (win?.document?.readyState !== "complete") return;
      } catch {
        return finish();
      }
      if ((win.__sellapadPending || 0) > 0 || Date.now() - openedAt < MIN_MS) {
        quietSince = null;
        return;
      }
      quietSince ??= Date.now();
      if (Date.now() - quietSince >= QUIET_MS) finish();
    }, 250);

    current.frames.add(frame);
    document.body.appendChild(frame);
  });

const saveAll = async (user) => {
  const current = { cancelled: false, frames: new Set() };
  run = current;
  const queue = pagesFor(user);
  emit({ running: true, done: 0, total: queue.length });

  try {
    await navigator.serviceWorker.ready;
    const worker = async () => {
      while (queue.length && !current.cancelled && navigator.onLine) {
        await loadInBackground(queue.shift(), current);
        if (!current.cancelled) emit({ done: state.done + 1 });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));

    if (!current.cancelled && !queue.length) {
      const savedAt = Date.now();
      writeLastRun({ user: user.id, at: savedAt });
      emit({ savedAt });
    }
  } finally {
    if (run === current) {
      run = null;
      emit({ running: false });
    }
  }
};

/**
 * Save every allowed page for offline use, unless that was done for this user
 * in the last hour (or `force`). Only in the main window, online, with the
 * offline service worker on.
 */
export const saveDataForOffline = (user, { force = false } = {}) => {
  if (typeof window === "undefined" || !user || run || isBackgroundCopy()) return;
  if (!offlineEnabled() || !("serviceWorker" in navigator) || !navigator.onLine) return;

  const last = readLastRun();
  const fresh = last && last.user === user.id && Date.now() - last.at < STALE_AFTER_MS;
  if (last?.user === user.id && !state.savedAt) emit({ savedAt: last.at });
  if (fresh && !force) return;

  saveAll(user).catch((error) => console.error("Saving pages for offline use failed:", error));
};

/** Signing in: the next save runs whatever the last one was */
export const forgetOfflineSave = () => {
  writeLastRun(null);
  emit({ savedAt: null });
};

/** Signing out: stop at once, so nothing of this user is saved after they leave */
export const stopOfflineSave = () => {
  if (run) {
    run.cancelled = true;
    run.frames.forEach((frame) => frame.remove());
    run.frames.clear();
  }
  forgetOfflineSave();
};
