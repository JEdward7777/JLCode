// The pairing approval page (settled design §3, §7). Everything the machine
// supplied (hostname) or the proxy computed (place, address) is shown with
// textContent only — never innerHTML (§9).
(() => {
  const $ = (id) => document.getElementById(id);
  const message = (text, error) => {
    $("message").textContent = text;
    $("message").className = error ? "error" : "";
  };
  let code = "";

  async function post(path, body) {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 401) {
      // The Worker never sees a static page's request, so the sign-in hop is ours.
      location.href = "/auth/github?next=/pair";
      return undefined;
    }
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  $("lookup").addEventListener("submit", async (e) => {
    e.preventDefault();
    code = $("code").value.trim().toUpperCase();
    $("confirm").hidden = true;
    message("");
    const r = await post("/pair/info", { userCode: code });
    if (!r) return;
    if (r.status !== 200) {
      message(r.json.message || `That code was not found (${r.status}).`, true);
      return;
    }
    $("hostname").textContent = r.json.hostname || "?";
    $("place").textContent = r.json.place || "unknown";
    $("ip").textContent = r.json.ip || "unknown";
    const age = Number(r.json.ageSeconds) || 0;
    $("age").textContent = age < 60 ? `${age} s ago` : `${Math.round(age / 60)} min ago`;
    $("confirm").hidden = false;
  });

  async function decide(path, done) {
    const r = await post(path, { userCode: code });
    if (!r) return;
    $("confirm").hidden = true;
    if (r.status === 200) message(done);
    else message(r.json.message || `The proxy answered ${r.status}.`, true);
  }
  $("approve").addEventListener("click", () => decide("/pair/approve", "Approved — the machine finishes pairing within a few seconds."));
  $("deny").addEventListener("click", () => decide("/pair/deny", "Denied — the machine was told."));
})();
