/* =====================================================================
 * CORRECTIF COMPAGNON : funding_fix.js
 * Active le bouton "Type de financement de l'achat" (CA_ENTREPRISE vs CLIENT_GROS)
 * sans toucher ni supprimer votre fichier app.js existant.
 * ===================================================================== */
(() => {
  const FUNDING_CHOICES = [
    {
      value: 'CA_ENTREPRISE',
      label: 'Stock boutique (payé sur notre CA / compte)',
      hint: "Sortie de caisse déduite de notre chiffre d'affaires réalisé."
    },
    {
      value: 'CLIENT_GROS',
      label: 'Commande en gros (payé par le client)',
      hint: 'Aucune sortie sur notre compte : seul le bénéfice net est comptabilisé.'
    }
  ];

  function syncFundingUI(value) {
    const chosen = FUNDING_CHOICES.find((o) => o.value === value) || FUNDING_CHOICES[0];
    const hidden = document.getElementById('pur-funding');
    const label = document.getElementById('label-pur-funding');
    const hint = document.getElementById('pur-funding-hint');

    if (hidden) hidden.value = chosen.value;
    if (label) label.textContent = chosen.label;
    if (hint) hint.textContent = chosen.hint;

    // Recalculer l'impact caisse affiché dans le récapitulatif d'achat
    const qty = Number(document.getElementById('pur-qty')?.value || 0);
    const unit = Number(document.getElementById('pur-unit-price')?.value || 0);
    const ship = Number(document.getElementById('pur-shipping')?.value || 0);
    const other = Number(document.getElementById('pur-other')?.value || 0);
    const totalCost = qty * unit + ship + other;

    const impactEl = document.getElementById('calc-pur-cash-impact');
    if (impactEl) {
      if (chosen.value === 'CLIENT_GROS') {
        impactEl.textContent = '0 FCFA (payé par client)';
        impactEl.className = 'text-green mono';
      } else {
        impactEl.textContent = `−${Math.round(totalCost).toLocaleString('fr-FR')} FCFA`;
        impactEl.className = 'text-orange mono';
      }
    }

    if (typeof window.recalcPurchaseForm === 'function') {
      window.recalcPurchaseForm();
    }
  }

  function closeSheet() {
    const overlay = document.getElementById('sheet-overlay');
    if (overlay) overlay.classList.add('hidden');
  }

  function openFundingSheet() {
    const overlay = document.getElementById('sheet-overlay');
    const title = document.getElementById('sheet-title');
    const optionsBox = document.getElementById('sheet-options');
    const current = document.getElementById('pur-funding')?.value || 'CA_ENTREPRISE';

    if (!overlay || !optionsBox) return;

    if (title) title.textContent = 'Type de financement';
    optionsBox.innerHTML = '';

    FUNDING_CHOICES.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sheet-option' + (opt.value === current ? ' active selected' : '');
      btn.innerHTML = `<strong>${opt.label}</strong><small style="display:block;opacity:.75;margin-top:2px;">${opt.hint}</small>`;
      btn.addEventListener('click', () => {
        syncFundingUI(opt.value);
        closeSheet();
      });
      optionsBox.appendChild(btn);
    });

    overlay.classList.remove('hidden');
  }

  function initFundingFix() {
    const trigger = document.getElementById('trigger-pur-funding');
    if (trigger && !trigger.dataset.fundingFixBound) {
      trigger.dataset.fundingFixBound = '1';
      trigger.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openFundingSheet();
      });
    }

    // Mettre à jour l'impact caisse quand on tape la quantité ou les prix
    ['pur-qty', 'pur-unit-price', 'pur-shipping', 'pur-other'].forEach((id) => {
      const el = document.getElementById(id);
      if (el && !el.dataset.fundingFixBound) {
        el.dataset.fundingFixBound = '1';
        el.addEventListener('input', () => {
          syncFundingUI(document.getElementById('pur-funding')?.value || 'CA_ENTREPRISE');
        });
      }
    });

    const closeBtn = document.getElementById('btn-close-sheet');
    if (closeBtn && !closeBtn.dataset.fundingFixBound) {
      closeBtn.dataset.fundingFixBound = '1';
      closeBtn.addEventListener('click', closeSheet);
    }

    syncFundingUI(document.getElementById('pur-funding')?.value || 'CA_ENTREPRISE');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initFundingFix);
  } else {
    initFundingFix();
  }
})();
