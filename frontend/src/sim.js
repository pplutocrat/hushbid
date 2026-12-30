// Clearly-labeled offline browser simulation fallback (no wallet / no tBNB needed)
const BOND = 0.05;
const RESERVE = 0.005;

const defaults = [
  { name: "Alice", bid: "0.022" },
  { name: "Bob", bid: "0.038" },
  { name: "Cara", bid: "0.031" },
];

async function sealLocal(text) {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 128 }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text));
  const hex = Array.from(new Uint8Array(buf).slice(0, 12))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return "0x" + hex + "...";
}

export function initSimulation() {
  const container = document.getElementById("sim-bidders");
  const resultEl = document.getElementById("sim-result");
  const runBtn = document.getElementById("sim-run");
  const resetBtn = document.getElementById("sim-reset");
  if (!container || !runBtn || !resetBtn) return;

  function render() {
    container.innerHTML = "";
    defaults.forEach((d, idx) => {
      const box = document.createElement("div");
      box.className = "sim-bidder";
      box.innerHTML = `
        <div style="font-weight:600; margin-bottom:6px;">${d.name} (locks ${BOND} tBNB)</div>
        <label class="field">
          Sealed bid (tBNB)
          <input type="number" step="0.001" min="0" value="${d.bid}" data-sim-idx="${idx}" />
        </label>
        <div class="muted mono" id="sim-cipher-${idx}" style="margin-top:6px;">Ciphertext: pending</div>
      `;
      container.appendChild(box);
    });
    resultEl.innerHTML = "";
  }

  runBtn.addEventListener("click", async () => {
    const inputs = Array.from(container.querySelectorAll("input[data-sim-idx]"));
    const entries = [];
    for (let i = 0; i < inputs.length; i++) {
      const raw = parseFloat(inputs[i].value);
      const valid = Number.isFinite(raw) && raw >= 0 && raw <= BOND;
      const effective = valid ? raw : 0;
      const cipher = await sealLocal(`${defaults[i].name}:${raw}`);
      const cEl = document.getElementById(`sim-cipher-${i}`);
      if (cEl) cEl.textContent = `Sealed: ${cipher}`;
      entries.push({ name: defaults[i].name, raw, effective, overBond: Number.isFinite(raw) && raw > BOND });
    }

    let best = RESERVE - 1e-9;
    let winner = null;
    for (const e of entries) {
      if (e.effective > best) {
        best = e.effective;
        winner = e;
      }
    }

    if (!winner) {
      resultEl.innerHTML = `<div class="banner warn"><strong>Cancelled:</strong> No valid bid met the ${RESERVE} tBNB reserve. Every bidder reclaims their full ${BOND} tBNB bond.</div>`;
      return;
    }

    const lines = entries.map((e) => {
      if (e.name === winner.name) {
        const refund = (BOND - e.effective).toFixed(4);
        return `<li><strong>${e.name} (Winner):</strong> pays ${e.effective.toFixed(4)} tBNB from bond, reclaims ${refund} tBNB.</li>`;
      }
      const note = e.overBond ? " (bid exceeded bond, treated as encrypted 0)" : "";
      return `<li><strong>${e.name}:</strong> losing bid stays sealed${note}; reclaims full ${BOND.toFixed(4)} tBNB bond.</li>`;
    });

    resultEl.innerHTML = `
      <div class="banner ok">
        <strong>Settled (Simulated):</strong> Winner is <strong>${winner.name}</strong> at <strong>${winner.effective.toFixed(4)} tBNB</strong>. Seller collects ${winner.effective.toFixed(4)} tBNB.
      </div>
      <ul style="margin:8px 0 0 18px; font-size:0.9rem;">${lines.join("")}</ul>
    `;
  });

  resetBtn.addEventListener("click", render);
  render();
}
