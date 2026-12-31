/* =====================================================================
 * PATCH À INTÉGRER DANS app.js (distinction CA_ENTREPRISE vs CLIENT_GROS)
 * =====================================================================
 * 1) Ajouter les options du sélecteur sombre #trigger-pur-funding :
 *    - 'CA_ENTREPRISE' : "Stock boutique (payé sur notre CA / compte)"
 *    - 'CLIENT_GROS'   : "Commande en gros (payé par le client)"
 *
 * 2) Dans le calcul de prévisualisation d'achat (#purchase-form) :
 *    Mettre à jour #calc-pur-cash-impact et #pur-funding-hint
 *
 * 3) Lors de l'insertion Supabase dans la table purchases :
 *    Inclure `funding_source: document.getElementById('pur-funding')?.value || 'CA_ENTREPRISE'`
 *
 * 4) Lors du calcul de la trésorerie / caisse disponible pour racheter du stock :
 *    Déduire uniquement les achats où `funding_source === 'CA_ENTREPRISE'`
 * ===================================================================== */

export const FUNDING_OPTIONS = [
  {
    value: 'CA_ENTREPRISE',
    label: 'Stock boutique (payé sur notre CA / compte)',
    sub: 'Sortie de caisse déduite du CA réalisé'
  },
  {
    value: 'CLIENT_GROS',
    label: 'Commande en gros (payé par le client)',
    sub: '0 FCFA sorti de notre caisse — bénéfice net conservé'
  }
];

export function updatePurchaseCashImpact(totalCost) {
  const funding = document.getElementById('pur-funding')?.value || 'CA_ENTREPRISE';
  const impactEl = document.getElementById('calc-pur-cash-impact');
  const hintEl = document.getElementById('pur-funding-hint');

  if (funding === 'CLIENT_GROS') {
    if (impactEl) {
      impactEl.textContent = '0 FCFA (payé par client)';
      impactEl.className = 'text-green mono';
    }
    if (hintEl) {
      hintEl.textContent = 'Aucune sortie sur notre compte : seul le bénéfice est comptabilisé lors de la vente.';
    }
  } else {
    if (impactEl) {
      impactEl.textContent = `-${Math.round(totalCost).toLocaleString('fr-FR')} FCFA`;
      impactEl.className = 'text-orange mono';
    }
    if (hintEl) {
      hintEl.textContent = "Sortie de caisse déduite de notre chiffre d'affaires réalisé.";
    }
  }
}

export function computeTreasuryAndProfit(sales = [], purchases = []) {
  const validSales = sales.filter((s) => (s.status || 'ACTIVE') !== 'CANCELLED');

  const caTotal = validSales.reduce((sum, s) => sum + Number(s.total_amount || 0), 0);
  const beneficeTotal = validSales.reduce((sum, s) => sum + Number(s.profit || 0), 0);

  const achatsSurCA = purchases
    .filter((p) => (p.funding_source || 'CA_ENTREPRISE') === 'CA_ENTREPRISE')
    .reduce((sum, p) => sum + Number(p.total_cost || 0), 0);

  const achatsClientGros = purchases
    .filter((p) => p.funding_source === 'CLIENT_GROS')
    .reduce((sum, p) => sum + Number(p.total_cost || 0), 0);

  const caisseDisponible = caTotal - achatsSurCA;

  return {
    caTotal,
    achatsSurCA,
    achatsClientGros,
    caisseDisponible,
    beneficeTotal
  };
}
