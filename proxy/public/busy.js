// @ts-check
// The "GitHub is limiting sign-ins" page (the Worker's 503 github_busy answer):
// counts down GitHub's own Retry-After (plus a margin, both in data-wait) and then
// starts a fresh sign-in by itself. Auto-retries are capped per tab so a page left
// open can never become the sign-in loop GitHub's limits exist to stop.

const MAX_AUTO = 3; // automatic retries in a row, per tab
const WINDOW_MS = 30 * 60 * 1000; // the count resets after this long
const KEY = "jlf-busy-auto";

/** @returns {{ n: number, t: number }} */
function readCount() {
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (raw && typeof raw.n === "number" && typeof raw.t === "number" && Date.now() - raw.t < WINDOW_MS) return raw;
  } catch {
    // storage unavailable or garbled: start fresh
  }
  return { n: 0, t: Date.now() };
}

/** @param {{ n: number, t: number }} c */
function writeCount(c) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(c));
  } catch {
    // without storage the cap cannot be kept, so auto-retry is refused below
  }
}

/** @param {number} s */
function clock(s) {
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}:${String(r).padStart(2, "0")}` : `${r}s`;
}

const el = document.getElementById("countdown");
const href = el?.dataset.href ?? "";
const wait = Number(el?.dataset.wait);
if (el && href.startsWith("/auth/github") && Number.isFinite(wait)) {
  const count = readCount();
  let storageOk = true;
  try {
    sessionStorage.setItem(KEY + "-probe", "1");
    sessionStorage.removeItem(KEY + "-probe");
  } catch {
    storageOk = false;
  }
  if (!storageOk || count.n >= MAX_AUTO) {
    el.textContent = "Automatic retries stopped — try again yourself when you're ready.";
  } else {
    const due = Date.now() + wait * 1000;
    const tick = () => {
      const left = Math.max(0, Math.ceil((due - Date.now()) / 1000));
      el.textContent = `Trying again automatically in ${clock(left)}…`;
      if (left > 0) return;
      clearInterval(timer);
      writeCount({ n: count.n + 1, t: Date.now() });
      el.textContent = "Trying again…";
      location.assign(href);
    };
    const timer = setInterval(tick, 1000);
    tick();
  }
}
