/* =====================================================================
 * MODULE COMPAGNON : treasury_ops.js (v6)
 * - Injection de capital (public.capital_injections)
 * - Retrait / partage entre 5 membres (public.partner_payouts)
 * - Lit v_treasury_summary (Caisse = CA + I - Y - Rachats CA)
 * ===================================================================== */
(() => {
  const MEMBER_COUNT = 5;

  function fmtFcfa(n) {
    return `${Math.round(Number(n || 0)).toLocaleString('fr-FR')} FCFA`;
  }

  function getClient() {
    return window.supabaseClient || window.sb || window.supabase || null;
  }

  function ensureTreasuryCards() {
    const adminView = document.getElementById('ops-admin');
    if (!adminView || document.getElementById('treasury-ops-card')) return;

    const today = new Date().toISOString().slice(0, 10);
    const card = document.createElement('div');
    card.id = 'treasury-ops-card';
    card.className = 'card card-3d';
    card.innerHTML = `
      <div class="card-header">
        <div>
          <h3>Capital & Caisse (5 associés)</h3>
          <div class="card-sub">Injections (+I) et retraits de caisse (−Y) partagés ÷ 5</div>
        </div>
        <span class="badge-blue">÷ ${MEMBER_COUNT}</span>
      </div>

      <div class="stack-md">
        <div id="treasury-live-strip" class="calc-box">
          <div><span>Caisse disponible</span> <strong id="live-caisse-dispo" class="text-green mono">—</strong></div>
          <div><span>Total retraits caisse</span> <strong id="live-retraits-total" class="text-orange mono">—</strong></div>
          <div><span>Bénéfice (sur capital)</span> <strong id="live-benefice-cycle" class="text-blue mono">—</strong></div>
        </div>

        <form id="capital-injection-form" class="stack-sm">
          <h4>Injection de capital</h4>
          <div class="form-grid-2">
            <div class="field">
              <label for="inj-date">Date</label>
              <input id="inj-date" type="date" value="${today}" required />
            </div>
            <div class="field">
              <label for="inj-amount">Montant (FCFA)</label>
              <input id="inj-amount" type="number" min="1" step="1" inputmode="numeric" placeholder="50000" required />
            </div>
          </div>
          <div class="field">
            <label for="inj-contributor">Contributeur / Note</label>
            <input id="inj-contributor" type="text" placeholder="Ex: Apport complémentaire stock" />
          </div>
          <button type="submit" class="btn btn-primary">Enregistrer l'injection de capital</button>
        </form>

        <div class="divider"></div>

        <form id="partner-payout-form" class="stack-sm">
          <h4>Retrait de caisse / Partage entre les 5 membres</h4>
          <div class="form-grid-2">
            <div class="field">
              <label for="payout-date">Date</label>
              <input id="payout-date" type="date" value="${today}" required />
            </div>
            <div class="field">
              <label for="payout-total">Montant retiré de la caisse (FCFA)</label>
              <input id="payout-total" type="number" min="5" step="1" inputmode="numeric" placeholder="50000" required />
            </div>
          </div>
          <div class="calc-box">
            <div><span>Part par membre (÷ 5)</span> <strong id="calc-payout-share" class="text-green mono">0 FCFA</strong></div>
            <div><span>Reste éventuel</span> <strong id="calc-payout-rem" class="mono">0 FCFA</strong></div>
          </div>
          <div class="field">
            <label for="payout-note">Motif (facultatif)</label>
            <input id="payout-note" type="text" placeholder="Ex: Partage bénéfices (sortie de caisse)" />
          </div>
          <button type="submit" class="btn btn-success">Valider le retrait de caisse</button>
        </form>

        <div class="divider"></div>
        <div>
          <h4>Historique récent (Injections & Retraits)</h4>
          <div id="treasury-ops-history" class="tx-list" style="margin-top:8px;">
            <div class="muted">Chargement…</div>
          </div>
        </div>
      </div>
    `;

    adminView.prepend(card);
    bindTreasuryEvents();
    refreshTreasurySummaryAndHistory();
  }

  function updatePayoutPreview() {
    const total = Math.max(0, Math.floor(Number(document.getElementById('payout-total')?.value || 0)));
    const share = Math.floor(total / MEMBER_COUNT);
    const rem = total - share * MEMBER_COUNT;

    const shareEl = document.getElementById('calc-payout-share');
    const remEl = document.getElementById('calc-payout-rem');
    if (shareEl) shareEl.textContent = fmtFcfa(share);
    if (remEl) remEl.textContent = fmtFcfa(rem);
  }

  async function refreshTreasurySummaryAndHistory() {
    const box = document.getElementById('treasury-ops-history');
    const client = getClient();
    if (!box) return;
    if (!client) {
      box.innerHTML = '<div class="muted">Connexion Supabase en attente…</div>';
      return;
    }

    const [sumRes, injRes, payRes] = await Promise.all([
      client.from('v_treasury_summary').select('*').maybeSingle(),
      client.from('capital_injections').select('*').order('created_at', { ascending: false }).limit(10),
      client.from('partner_payouts').select('*').order('created_at', { ascending: false }).limit(10)
    ]);

    if (sumRes.data) {
      const caisseEl = document.getElementById('live-caisse-dispo');
      const retraitsEl = document.getElementById('live-retraits-total');
      const benefEl = document.getElementById('live-benefice-cycle');
      if (caisseEl) caisseEl.textContent = fmtFcfa(sumRes.data.caisse_disponible);
      if (retraitsEl) retraitsEl.textContent = `−${fmtFcfa(sumRes.data.total_retraits_caisse)}`;
      if (benefEl) benefEl.textContent = fmtFcfa(sumRes.data.benefice_sur_capital_engage);
    }

    const items = [];
    (injRes.data || []).forEach((r) => items.push({
      kind: 'INJECTION',
      date: r.injection_date || r.created_at,
      amount: Number(r.amount || 0),
      label: r.contributor_name || r.note || 'Injection de capital'
    }));
    (payRes.data || []).forEach((r) => items.push({
      kind: 'PAYOUT',
      date: r.payout_date || r.created_at,
      amount: Number(r.total_amount || 0),
      perMember: Number(r.per_member_amount || Math.floor((r.total_amount || 0) / MEMBER_COUNT)),
      label: r.note || 'Retrait caisse (5 membres)'
    }));

    items.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));

    if (!items.length) {
      box.innerHTML = '<div class="muted">Aucune injection ni retrait enregistré.</div>';
      return;
    }

    box.innerHTML = items.slice(0, 12).map((it) => {
      if (it.kind === 'INJECTION') {
        return `<div class="tx-item"><div><strong>+ Injection capital</strong><div class="muted">${it.label} • ${String(it.date).slice(0, 10)}</div></div><strong class="text-blue mono">+${fmtFcfa(it.amount)}</strong></div>`;
      }
      return `<div class="tx-item"><div><strong>− Retrait caisse (÷5)</strong><div class="muted">${it.label} (${fmtFcfa(it.perMember)} / membre) • ${String(it.date).slice(0, 10)}</div></div><strong class="text-orange mono">−${fmtFcfa(it.amount)}</strong></div>`;
    }).join('');
  }

  function bindTreasuryEvents() {
    const payoutInput = document.getElementById('payout-total');
    if (payoutInput && !payoutInput.dataset.bound) {
      payoutInput.dataset.bound = '1';
      payoutInput.addEventListener('input', updatePayoutPreview);
    }

    const injForm = document.getElementById('capital-injection-form');
    if (injForm && !injForm.dataset.bound) {
      injForm.dataset.bound = '1';
      injForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const client = getClient();
        if (!client) return alert('Client Supabase indisponible.');

        const amount = Number(document.getElementById('inj-amount')?.value || 0);
        const injection_date = document.getElementById('inj-date')?.value || new Date().toISOString().slice(0, 10);
        const contributor_name = (document.getElementById('inj-contributor')?.value || '').trim() || null;

        if (!(amount > 0)) return alert('Montant invalide.');

        const { error } = await client.from('capital_injections').insert({
          injection_date,
          amount,
          contributor_name,
          note: contributor_name
        });

        if (error) return alert('Erreur injection : ' + error.message);

        injForm.reset();
        document.getElementById('inj-date').value = injection_date;
        await refreshTreasurySummaryAndHistory();
        if (typeof window.loadAllData === 'function') window.loadAllData();
      });
    }

    const payForm = document.getElementById('partner-payout-form');
    if (payForm && !payForm.dataset.bound) {
      payForm.dataset.bound = '1';
      payForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const client = getClient();
        if (!client) return alert('Client Supabase indisponible.');

        const total_amount = Math.floor(Number(document.getElementById('payout-total')?.value || 0));
        const payout_date = document.getElementById('payout-date')?.value || new Date().toISOString().slice(0, 10);
        const note = (document.getElementById('payout-note')?.value || '').trim() || null;

        if (!(total_amount > 0)) return alert('Montant invalide.');

        const per_member_amount = Math.floor(total_amount / MEMBER_COUNT);

        const { error } = await client.from('partner_payouts').insert({
          payout_date,
          total_amount,
          member_count: MEMBER_COUNT,
          per_member_amount,
          payout_type: 'PARTAGE_5_MEMBRES',
          note
        });

        if (error) return alert('Erreur retrait : ' + error.message);

        payForm.reset();
        document.getElementById('payout-date').value = payout_date;
        updatePayoutPreview();
        await refreshTreasurySummaryAndHistory();
        if (typeof window.loadAllData === 'function') window.loadAllData();
      });
    }
  }

  const observer = new MutationObserver(() => ensureTreasuryCards());
  observer.observe(document.body, { childList: true, subtree: true });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensureTreasuryCards);
  } else {
    ensureTreasuryCards();
  }
})();
