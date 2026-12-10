// Reference timer (spec A.4). Timestamp-based: a tick counter loses time
// when a phone backgrounds the tab, an end timestamp does not.
// Shells use this as-is; the session machine never runs it.

export function createTimer({ ms, alertAt, onTick, onAlert, onDone }) {
  let endsAt = Date.now() + ms, paused = false, remain = 0, iv = null;
  const fired = new Set();
  const stop = () => { if (iv) { clearInterval(iv); iv = null; } };
  const tick = () => {
    if (paused) return;
    const left = endsAt - Date.now();
    onTick(Math.max(0, left) / ms);
    for (const p of alertAt) {
      if (!fired.has(p) && left <= ms * (1 - p)) { fired.add(p); onAlert(p); }
    }
    if (left <= 0) { stop(); onDone(); }
  };
  iv = setInterval(tick, 200);
  return {
    pause()  { if (paused) return; paused = true; remain = endsAt - Date.now(); },
    resume() { if (!paused) return; paused = false; endsAt = Date.now() + remain; },
    cancel() { stop(); },
    isPaused: () => paused
  };
}
