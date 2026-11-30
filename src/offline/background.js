// Background copies of the app (see prefetch.js).
//
// After sign-in the app opens every page the user may use in a hidden frame,
// so each page loads its data the normal way and the offline service worker
// saves it. Those copies must never change anything, so inside one:
//  - only GET requests leave it (no sales, no logout, nothing written)
//  - nothing is written to this computer's storage (token, parked orders...)
//  - it can't take the keyboard focus from the cashier
// and it counts its requests in flight, so the main window knows when the
// page has finished loading.
//
// Imported first in _app.js so this runs before any page code.

export const BACKGROUND_NAME = "sellapad-offline-copy";

export const isBackgroundCopy = () =>
  typeof window !== "undefined" && window.name === BACKGROUND_NAME && window.top !== window;

const READ_ONLY = "SellaPad background copy: only reads are allowed";

if (isBackgroundCopy()) {
  window.__sellapadPending = 0;
  const started = () => {
    window.__sellapadPending += 1;
  };
  const ended = () => {
    window.__sellapadPending = Math.max(0, window.__sellapadPending - 1);
  };
  const isRead = (method) => !method || ["GET", "HEAD"].includes(String(method).toUpperCase());

  // fetch (services/api.js)
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const method = init.method || (input instanceof Request ? input.method : "GET");
    if (!isRead(method)) return Promise.reject(new Error(READ_ONLY));
    started();
    return nativeFetch(input, init).finally(ended);
  };

  // XMLHttpRequest (axios, services/http.js)
  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function open(method, ...rest) {
    if (!isRead(method)) throw new Error(READ_ONLY);
    return nativeOpen.call(this, method, ...rest);
  };
  XMLHttpRequest.prototype.send = function send(...args) {
    started();
    this.addEventListener("loadend", ended, { once: true });
    return nativeSend.apply(this, args);
  };

  // Storage is shared with the real window: read it, never change it
  Storage.prototype.setItem = function setItem() {};
  Storage.prototype.removeItem = function removeItem() {};
  Storage.prototype.clear = function clear() {};

  // Autofocused inputs (barcode box, search) would pull focus out of the till
  HTMLElement.prototype.focus = function focus() {};
  window.alert = () => {};
  window.confirm = () => false;
  window.print = () => {};
}
