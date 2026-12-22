// The fleet page placeholder (X-05c): reads /fleet/state and lists the roster.
// The real page — tabs, the sandboxed frame, the roster socket — is X-05d.
// Machine-supplied text is rendered with textContent only (settled design §9).
(async () => {
  const status = document.getElementById("status");
  const list = document.getElementById("instances");
  let res;
  try {
    res = await fetch("/fleet/state", { headers: { accept: "application/json" } });
  } catch {
    status.textContent = "The fleet proxy did not answer.";
    return;
  }
  if (res.status === 401) {
    status.textContent = "";
    const a = document.createElement("a");
    a.href = "/auth/github?next=/";
    a.textContent = "Sign in with GitHub";
    status.append(a);
    return;
  }
  const body = await res.json().catch(() => ({}));
  if (res.status === 403 || res.status === 503) {
    status.textContent = body.message || "This proxy is not available.";
    return;
  }
  if (!res.ok) {
    status.textContent = `The fleet proxy answered ${res.status}.`;
    return;
  }
  status.textContent = `Signed in as ${body.login ?? "?"} — ${body.instances.length} instance(s), ${body.machines.length} machine(s).`;
  for (const inst of body.instances) {
    const li = document.createElement("li");
    li.textContent = `${inst.name} — ${inst.online ? "online" : "offline"}${inst.status && inst.status.awaiting.length ? ` · ${inst.status.awaiting.length} waiting` : ""}`;
    list.append(li);
  }
})();
