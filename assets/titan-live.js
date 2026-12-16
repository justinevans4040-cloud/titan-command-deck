(() => {
  const STATE = {
    health: null,
    holds: [],
    missions: [],
    proofs: [],
    open: false,
    activeTab: "mdi",
    busy: false,
    lastReply: null,
  };

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok && data.ok === undefined) data.ok = false;
    return data;
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function updateSampleBadges() {
    const ok = Boolean(STATE.health?.ok);
    const label = ok ? "LIVE · WAKE + GEMINI" : "WAKE · CHECK ENV";
    document.querySelectorAll(".tag.sample").forEach((el) => {
      el.textContent = label;
      el.style.color = ok ? "#22d3ee" : "#fb923c";
      el.style.borderColor = ok ? "rgba(34,211,238,0.45)" : "rgba(251,146,60,0.45)";
    });
  }

  function toast(title, body, accent = "#22d3ee") {
    let host = document.getElementById("titan-live-toast-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "titan-live-toast-host";
      host.style.cssText =
        "position:fixed;top:16px;right:16px;z-index:9999;display:flex;flex-direction:column;gap:8px;max-width:380px;pointer-events:none;";
      document.body.appendChild(host);
    }
    const card = document.createElement("div");
    card.style.cssText = `background:#0b1017;border:1px solid ${accent};color:#e2e8f0;padding:10px 14px;border-radius:6px;font-family:'JetBrains Mono',monospace;font-size:11px;box-shadow:0 12px 32px rgba(0,0,0,0.6);pointer-events:auto;`;
    card.innerHTML = `<div style="color:${accent};font-weight:700;margin-bottom:4px;">${esc(title)}</div><div style="white-space:pre-wrap;line-height:1.4;">${esc(body)}</div>`;
    host.appendChild(card);
    setTimeout(() => card.remove(), 6500);
  }

  function mountHud() {
    if (document.getElementById("titan-live-hud")) return;

    const style = document.createElement("style");
    style.textContent = `
      #titan-live-hud { position:fixed; bottom:14px; right:14px; z-index:9990; font-family:'JetBrains Mono',monospace; color:#e2e8f0; }
      #titan-live-pill { display:flex; align-items:center; gap:8px; background:#0b1017; border:1px solid #22d3ee; color:#e2e8f0; padding:7px 12px; border-radius:999px; font-size:11px; cursor:pointer; box-shadow:0 8px 24px rgba(0,0,0,0.65); }
      #titan-live-dot { width:8px; height:8px; border-radius:50%; background:#22d3ee; display:inline-block; }
      #titan-live-drawer { width:440px; max-width:calc(100vw - 28px); max-height:72vh; background:#090d13; border:1px solid #1e293b; border-radius:8px; box-shadow:0 20px 50px rgba(0,0,0,0.85); display:none; flex-direction:column; overflow:hidden; margin-bottom:8px; }
      #titan-live-drawer.open { display:flex; }
      .tl-hdr { display:flex; justify-content:space-between; align-items:center; padding:10px 12px; background:#0f172a; border-bottom:1px solid #1e293b; font-size:11px; font-weight:700; }
      .tl-tabs { display:flex; border-bottom:1px solid #1e293b; background:#0b1017; }
      .tl-tab { flex:1; padding:7px 4px; background:none; border:none; color:#94a3b8; font-family:inherit; font-size:10px; cursor:pointer; border-bottom:2px solid transparent; }
      .tl-tab.active { color:#22d3ee; border-bottom-color:#22d3ee; }
      .tl-body { padding:10px 12px; overflow-y:auto; font-size:11px; display:flex; flex-direction:column; gap:8px; }
      .tl-card { background:#0f172a; border:1px solid #1e293b; border-radius:6px; padding:8px 10px; }
      .tl-btn { background:#164e63; color:#ecfeff; border:1px solid #22d3ee; padding:4px 8px; border-radius:4px; font-family:inherit; font-size:10px; cursor:pointer; }
      .tl-btn.warn { background:#451a03; border-color:#fb923c; color:#ffedd5; }
      .tl-inp { width:100%; box-sizing:border-box; background:#020617; border:1px solid #334155; color:#f8fafc; padding:6px 8px; border-radius:4px; font-family:inherit; font-size:11px; }
    `;
    document.head.appendChild(style);

    const hud = document.createElement("div");
    hud.id = "titan-live-hud";
    hud.innerHTML = `
      <div id="titan-live-drawer">
        <div class="tl-hdr">
          <span>WAKE + GEMINI LIVE MESH</span>
          <button id="tl-close" style="background:none;border:none;color:#94a3b8;cursor:pointer;font-family:inherit;">✕</button>
        </div>
        <div class="tl-tabs">
          <button class="tl-tab active" data-tab="mdi">MDI-02</button>
          <button class="tl-tab" data-tab="holds">HOLDS</button>
          <button class="tl-tab" data-tab="proofs">PROOFS</button>
          <button class="tl-tab" data-tab="status">WAKE</button>
        </div>
        <div class="tl-body" id="tl-body"></div>
      </div>
      <button id="titan-live-pill">
        <span id="titan-live-dot"></span>
        <span id="titan-live-pill-text">WAKE + GEMINI: CONNECTING…</span>
      </button>
    `;
    document.body.appendChild(hud);

    document.getElementById("titan-live-pill").onclick = () => {
      STATE.open = !STATE.open;
      document.getElementById("titan-live-drawer").classList.toggle("open", STATE.open);
      if (STATE.open) refreshAll();
    };
    document.getElementById("tl-close").onclick = () => {
      STATE.open = false;
      document.getElementById("titan-live-drawer").classList.remove("open");
    };
    hud.querySelectorAll(".tl-tab").forEach((btn) => {
      btn.onclick = () => {
        STATE.activeTab = btn.dataset.tab;
        hud.querySelectorAll(".tl-tab").forEach((b) => b.classList.toggle("active", b === btn));
        renderDrawer();
      };
    });
  }

  function renderDrawer() {
    const body = document.getElementById("tl-body");
    if (!body) return;

    if (STATE.activeTab === "mdi") {
      body.innerHTML = `
        <form id="tl-mdi-form" style="display:flex;gap:6px;">
          <input class="tl-inp" id="tl-mdi-input" placeholder="Send live order to Gemini 4 Hydrogen + WAKE…" />
          <button class="tl-btn" type="submit">RUN</button>
        </form>
        ${STATE.lastReply ? `<div class="tl-card" style="border-color:#22d3ee;"><div style="color:#22d3ee;font-weight:700;">${esc(STATE.lastReply.missionId)} · ${esc(STATE.lastReply.model)}</div><div style="margin-top:4px;white-space:pre-wrap;">${esc(STATE.lastReply.reply)}</div><div style="margin-top:4px;color:#64748b;font-size:10px;">SHA-256: ${esc((STATE.lastReply.proofHash || "").slice(0, 24))}…</div></div>` : ""}
        ${STATE.missions.slice(0, 5).map((m) => `<div class="tl-card"><div style="color:#94a3b8;font-size:10px;">${esc(m.id)} · ${esc(m.createdAt)}</div><div style="color:#f8fafc;margin-top:2px;">&gt; ${esc(m.prompt)}</div><div style="color:#cbd5e1;margin-top:4px;">${esc((m.reply || "").slice(0, 180))}</div></div>`).join("")}
      `;
      document.getElementById("tl-mdi-form").onsubmit = async (e) => {
        e.preventDefault();
        const inp = document.getElementById("tl-mdi-input");
        const prompt = inp.value.trim();
        if (!prompt) return;
        inp.value = "";
        await executeMdi(prompt);
      };
    } else if (STATE.activeTab === "holds") {
      body.innerHTML = STATE.holds
        .map(
          (h) => `
          <div class="tl-card">
            <div style="display:flex;justify-content:space-between;">
              <strong style="color:#f8fafc;">${esc(h.id)} · ${esc(h.ecn)}</strong>
              <span style="color:${h.status === "pending" ? "#fb923c" : "#22d3ee"};">${esc(h.status.toUpperCase())}</span>
            </div>
            <div style="color:#cbd5e1;margin:4px 0;">${esc(h.title)} (${esc(h.riskClass)})</div>
            ${h.geminiTriage ? `<div style="color:#38bdf8;font-size:10px;margin-bottom:4px;">Gemini Decision 2: ${esc(h.geminiTriage.recommendation)} (P(esc)=${esc(h.geminiTriage.escalationProb)})</div>` : ""}
            <div style="display:flex;gap:6px;margin-top:6px;">
              <button class="tl-btn" data-triage="${esc(h.id)}">Gemini Triage</button>
              <button class="tl-btn" data-decide="${esc(h.id)}" data-val="released">Release</button>
              <button class="tl-btn warn" data-decide="${esc(h.id)}" data-val="rejected">Reject</button>
            </div>
          </div>`
        )
        .join("");
      body.querySelectorAll("[data-triage]").forEach((b) => {
        b.onclick = async () => {
          const res = await api("/api/holds", {
            method: "POST",
            body: JSON.stringify({ action: "triage", id: b.dataset.triage }),
          });
          if (res.ok) toast("Gemini Decision 2 Triage", `${res.id}: ${res.triage.recommendation}`);
          else toast("Triage Error", res.error || "Failed", "#fb923c");
          await refreshAll();
        };
      });
      body.querySelectorAll("[data-decide]").forEach((b) => {
        b.onclick = async () => {
          const res = await api("/api/holds", {
            method: "POST",
            body: JSON.stringify({ action: "decide", id: b.dataset.decide, decision: b.dataset.val }),
          });
          if (res.ok) toast("Hold Persisted to WAKE", `${res.id} → ${res.status}`);
          else toast("Hold Error", res.error || "Failed", "#fb923c");
          await refreshAll();
        };
      });
    } else if (STATE.activeTab === "proofs") {
      body.innerHTML = `
        <form id="tl-proof-search" style="display:flex;gap:6px;">
          <input class="tl-inp" id="tl-proof-q" placeholder="Semantic search proofs (gemini-embedding-2)…" />
          <button class="tl-btn" type="submit">FIND</button>
        </form>
        ${STATE.proofs
          .slice(0, 8)
          .map(
            (p) => `
          <div class="tl-card">
            <div style="display:flex;justify-content:space-between;">
              <strong>${esc(p.name)}</strong>
              <button class="tl-btn" data-verify="${esc(p.id)}">Verify SHA-256</button>
            </div>
            <div style="color:#64748b;font-size:10px;margin-top:2px;">${esc((p.sha256 || "").slice(0, 32))}…</div>
          </div>`
          )
          .join("")}
      `;
      document.getElementById("tl-proof-search").onsubmit = async (e) => {
        e.preventDefault();
        const q = document.getElementById("tl-proof-q").value.trim();
        const res = await api(`/api/proofs${q ? `?q=${encodeURIComponent(q)}` : ""}`);
        if (res.ok) {
          STATE.proofs = res.proofs || [];
          renderDrawer();
        }
      };
      body.querySelectorAll("[data-verify]").forEach((b) => {
        b.onclick = async () => {
          const res = await api("/api/proofs", {
            method: "POST",
            body: JSON.stringify({ action: "verify", id: b.dataset.verify }),
          });
          if (res.ok) {
            toast("SHA-256 Verification", `${res.name}: ${res.verified ? "VERIFIED MATCH" : "MISMATCH"}`);
          } else {
            toast("Verify Error", res.error || "Failed", "#fb923c");
          }
        };
      });
    } else {
      const h = STATE.health;
      body.innerHTML = `
        <div class="tl-card">
          <div><strong>Cluster:</strong> WAKE (${h?.mongo?.connected ? "ONLINE" : "OFFLINE"})</div>
          <div><strong>Database:</strong> ${esc(h?.mongo?.db || "titan_command_deck")}</div>
          <div><strong>Gemini Key:</strong> ${h?.gemini?.configured ? "CONFIGURED" : "MISSING"}</div>
          <div><strong>Models:</strong> gemini-4-hydrogen · gemini-decision-2 · gemini-embedding-2</div>
          ${h?.counts ? `<div style="margin-top:6px;color:#94a3b8;">Holds Pending: ${h.counts.holdsPending}/${h.counts.holdsTotal} · Missions: ${h.counts.missions} · Proofs: ${h.counts.proofs} · Audits: ${h.counts.audits}</div>` : ""}
          ${h?.mongo?.error ? `<div style="margin-top:6px;color:#fb923c;">${esc(h.mongo.error)}</div>` : ""}
        </div>
      `;
    }
  }

  async function executeMdi(prompt) {
    toast("MDI-02 → Gemini 4 Hydrogen", "Routing via MongoDB WAKE…");
    const res = await api("/api/mdi", { method: "POST", body: JSON.stringify({ prompt }) });
    if (res.ok) {
      STATE.lastReply = res;
      toast(`MDI-02 (${res.missionId})`, res.reply);
      await refreshAll();
    } else {
      toast("MDI-02 Error", res.error || "Request failed", "#fb923c");
    }
  }

  async function refreshAll() {
    const [health, holds, mdi, proofs] = await Promise.all([
      api("/api/health"),
      api("/api/holds"),
      api("/api/mdi"),
      api("/api/proofs"),
    ]);
    STATE.health = health;
    if (holds.ok) STATE.holds = holds.holds || [];
    if (mdi.ok) STATE.missions = mdi.missions || [];
    if (proofs.ok) STATE.proofs = proofs.proofs || [];

    const dot = document.getElementById("titan-live-dot");
    const txt = document.getElementById("titan-live-pill-text");
    if (dot && txt) {
      const ok = Boolean(health?.ok && health?.gemini?.configured);
      dot.style.background = health?.ok ? (ok ? "#22d3ee" : "#facc15") : "#fb923c";
      txt.textContent = health?.ok
        ? `WAKE LIVE · ${health.counts?.missions ?? 0} MISSIONS · ${health.counts?.holdsPending ?? 0} HOLDS`
        : "WAKE OFFLINE · CHECK ENV";
    }
    updateSampleBadges();
    renderDrawer();
  }

  function attachDomHooks() {
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Enter") return;
        const target = e.target;
        if (!(target instanceof HTMLInputElement)) return;
        const ph = (target.getAttribute("placeholder") || "").toLowerCase();
        if (ph.includes("order or ask anything") && target.value.trim()) {
          executeMdi(target.value.trim());
        }
      },
      true
    );
  }

  window.addEventListener("DOMContentLoaded", () => {
    mountHud();
    attachDomHooks();
    refreshAll();
    setInterval(updateSampleBadges, 2000);
  });
})();
