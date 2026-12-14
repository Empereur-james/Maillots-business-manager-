/* ============================================================================
 * MAILLOT BUSINESS MANAGER — CLIENT PWA PRODUCTION (GITHUB PAGES READY)
 * Supabase Auth + PostgreSQL FIFO RPC + Realtime + Sync Hors-ligne Idempotente
 * ========================================================================== */

// Renseignez vos identifiants Supabase ici avant déploiement (ou via l'écran initial)
const DEFAULT_SUPABASE_URL = 'REMPLACER_PAR_VOTRE_SUPABASE_URL';
const DEFAULT_SUPABASE_ANON_KEY = 'REMPLACER_PAR_VOTRE_SUPABASE_ANON_KEY';

const STORAGE_KEYS = {
  CFG: 'mbm_supabase_cfg_v1',
  CACHE: 'mbm_readonly_cache_v1',
  QUEUE: 'mbm_offline_queue_v1',
  CONFLICTS: 'mbm_offline_conflicts_v1'
};

const CAT_ORDER = ['SUPPORTEURS', 'PRO', 'PRO_MAX'];
const WHOLESALE_MIN_QTY = 15;
const WHOLESALE_DISCOUNT_RATE = 0.10;

const state = {
  supabase: null,
  session: null,
  profile: null,
  authLock: false,
  realtimeChannel: null,
  isSyncing: false,
  isOnline: navigator.onLine,
  dashboardPeriod: 'month',
  selectedSaleCategory: 'SUPPORTEURS',
  deferredInstallPrompt: null,
  charts: { sales: null, profits: null },
  data: {
    profiles: [],
    categories: [],
    lots: [],
    sales: [],
    returns: [],
    expenses: [],
    auditLogs: []
  },
  currentReport: {
    title: '',
    headers: [],
    rows: []
  }
};

// ----------------------------------------------------------------------------
// UTILITAIRES
// ----------------------------------------------------------------------------

function $(id) { return document.getElementById(id); }

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtFCFA(val) {
  const num = Number(val || 0);
  return `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(num))} FCFA`;
}

function fmtInt(val) {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(Number(val || 0)));
}

function parseDateSafe(dateStr) {
  if (!dateStr) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  const d = new Date(dateStr);
  return Number.isNaN(d.getTime()) ? null : d;
}

function fmtDate(iso) {
  const d = parseDateSafe(iso);
  if (!d) return '—';
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function fmtDateTime(iso) {
  const d = parseDateSafe(iso);
  if (!d) return '—';
  return d.toLocaleString('fr-FR', {
    day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit'
  });
}

function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function generateUUID() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function showToast(message, type = 'info') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

function getProfileName(userId) {
  const p = state.data.profiles.find((x) => x.id === userId);
  return p ? p.full_name : 'Associé';
}

function getCategoryMap() {
  const map = {};
  state.data.categories.forEach((c) => { map[c.code] = c; });
  return map;
}

function isAdmin() {
  return state.profile?.role === 'ADMIN';
}

function isDateInPeriod(dateStr, period) {
  if (period === 'all') return true;
  const d = parseDateSafe(dateStr);
  if (!d) return false;
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (period === 'day') return d >= startOfDay;
  if (period === 'week') {
    const day = now.getDay();
    const diffToMon = (day === 0 ? 6 : day - 1);
    const startOfWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMon);
    return d >= startOfWeek;
  }
  if (period === 'month') return d >= new Date(now.getFullYear(), now.getMonth(), 1);
  if (period === 'year') return d >= new Date(now.getFullYear(), 0, 1);
  return true;
}

function periodLabel(period) {
  return { day: "Aujourd'hui", week: 'Semaine', month: 'Mois', year: 'Année', all: 'Cumul global' }[period] || period;
}

// ----------------------------------------------------------------------------
// CONFIGURATION SUPABASE & BOOTSTRAP
// ----------------------------------------------------------------------------

function loadSupabaseConfig() {
  if (
    DEFAULT_SUPABASE_URL.startsWith('https://') &&
    !DEFAULT_SUPABASE_URL.includes('REMPLACER') &&
    DEFAULT_SUPABASE_ANON_KEY.length > 20 &&
    !DEFAULT_SUPABASE_ANON_KEY.includes('REMPLACER')
  ) {
    return { url: DEFAULT_SUPABASE_URL, key: DEFAULT_SUPABASE_ANON_KEY };
  }
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.CFG) || 'null');
    if (saved && saved.url && saved.key) return saved;
  } catch (_) {}
  return null;
}

function initSupabaseClient(cfg) {
  state.supabase = window.supabase.createClient(cfg.url, cfg.key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false
    }
  });
}

async function boot() {
  registerServiceWorker();
  bindGlobalEvents();

  const cfg = loadSupabaseConfig();
  if (!cfg) {
    showConfigScreen();
    return;
  }

  initSupabaseClient(cfg);
  attachAuthListener();

  const { data: { session } } = await state.supabase.auth.getSession();
  if (session) {
    await onAuthenticated(session);
  } else {
    showLoginScreen();
  }
}

function attachAuthListener() {
  if (!state.supabase) return;
  state.supabase.auth.onAuthStateChange(async (event, sessionObj) => {
    if (event === 'SIGNED_OUT') {
      cleanupRealtime();
      state.session = null;
      state.profile = null;
      showLoginScreen();
    } else if (event === 'SIGNED_IN' && sessionObj) {
      await onAuthenticated(sessionObj);
    }
  });
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  }
}

function showConfigScreen() {
  $('login-screen').classList.add('hidden');
  $('app-shell').classList.add('hidden');
  $('config-screen').classList.remove('hidden');
  const existing = loadSupabaseConfig();
  if (existing) {
    $('cfg-url').value = existing.url;
    $('cfg-key').value = existing.key;
  }
}

function showLoginScreen() {
  $('config-screen').classList.add('hidden');
  $('app-shell').classList.add('hidden');
  $('login-screen').classList.remove('hidden');
}

async function onAuthenticated(session) {
  if (!session) return;
  if (state.authLock) return;
  if (state.session && state.session.access_token === session.access_token && state.profile) return;

  state.authLock = true;
  try {
    state.session = session;
    $('config-screen').classList.add('hidden');
    $('login-screen').classList.add('hidden');
    $('app-shell').classList.remove('hidden');

    $('pur-date').value = todayISO();
    $('exp-date').value = todayISO();

    restoreReadonlyCache();
    await fetchAllData();

    if (!state.profile || !state.profile.is_active) {
      showToast('Ce compte associé est désactivé ou introuvable.', 'error');
      await state.supabase.auth.signOut();
      return;
    }

    applyRoleVisibility();
    updateTopbarUser();
    subscribeRealtime();
    updateSyncUI();

    if (navigator.onLine) {
      await processOfflineQueue();
    }

    renderAll();
  } finally {
    state.authLock = false;
  }
}

function applyRoleVisibility() {
  const admin = isAdmin();
  document.querySelectorAll('.admin-only').forEach((el) => {
    el.classList.toggle('hidden', !admin);
  });
  activateSubtab(admin ? 'ops-purchases' : 'ops-history');
}

function updateTopbarUser() {
  const roleLabel = isAdmin() ? 'Administrateur' : 'Vendeur associé';
  $('topbar-user').textContent = `${state.profile.full_name} • ${roleLabel}`;
}

// ----------------------------------------------------------------------------
// SYNCHRONISATION DONNÉES & REALTIME SUPABASE
// ----------------------------------------------------------------------------

async function fetchAllData() {
  if (!state.supabase || !state.session) return;
  if (!navigator.onLine) {
    updateSyncUI();
    return;
  }

  try {
    const [pRes, cRes, lRes, sRes, rRes, eRes, aRes] = await Promise.all([
      state.supabase.from('profiles').select('*').order('created_at', { ascending: true }),
      state.supabase.from('categories').select('*').order('display_order', { ascending: true }),
      state.supabase.from('purchase_lots').select('*').order('purchase_date', { ascending: true }).order('created_at', { ascending: true }),
      state.supabase.from('sales').select('*').order('sold_at', { ascending: false }),
      state.supabase.from('stock_returns').select('*').order('created_at', { ascending: false }),
      state.supabase.from('expenses').select('*').order('expense_date', { ascending: false }).order('created_at', { ascending: false }),
      state.supabase.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(200)
    ]);

    const firstError = [pRes, cRes, lRes, sRes, rRes, eRes, aRes].find((r) => r.error)?.error;
    if (firstError) throw firstError;

    state.data.profiles = pRes.data || [];
    state.data.categories = cRes.data || [];
    state.data.lots = lRes.data || [];
    state.data.sales = sRes.data || [];
    state.data.returns = rRes.data || [];
    state.data.expenses = eRes.data || [];
    state.data.auditLogs = aRes.data || [];

    state.profile = state.data.profiles.find((p) => p.id === state.session.user.id) || null;
    saveReadonlyCache();
  } catch (err) {
    showToast(`Erreur de synchronisation : ${err.message}`, 'error');
  }
}

function saveReadonlyCache() {
  try {
    localStorage.setItem(STORAGE_KEYS.CACHE, JSON.stringify({
      savedAt: Date.now(),
      userId: state.session?.user?.id,
      data: state.data
    }));
  } catch (_) {}
}

function restoreReadonlyCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEYS.CACHE) || 'null');
    if (raw && raw.data) {
      state.data = raw.data;
      state.profile = state.data.profiles.find((p) => p.id === state.session?.user?.id) || null;
    }
  } catch (_) {}
}

let realtimeDebounceTimer = null;

function subscribeRealtime() {
  cleanupRealtime();
  const tables = ['profiles', 'categories', 'purchase_lots', 'sales', 'stock_returns', 'expenses', 'audit_logs'];
  const channel = state.supabase.channel('mbm-realtime-sync');

  tables.forEach((tbl) => {
    channel.on('postgres_changes', { event: '*', schema: 'public', table: tbl }, (payload) => {
      clearTimeout(realtimeDebounceTimer);
      realtimeDebounceTimer = setTimeout(async () => {
        await fetchAllData();
        renderAll();
        if (payload.table === 'sales' && payload.eventType === 'INSERT') {
          showToast('Nouvelle vente synchronisée en temps réel', 'info');
        } else if (payload.table === 'purchase_lots' && payload.eventType === 'INSERT') {
          showToast('Nouvel achat ajouté au stock en temps réel', 'info');
        } else if (payload.table === 'categories' && payload.eventType === 'UPDATE') {
          showToast('Tarifs mis à jour en temps réel', 'warning');
        }
      }, 150);
    });
  });

  channel.subscribe((status) => {
    if (status === 'SUBSCRIBED') updateSyncUI();
  });

  state.realtimeChannel = channel;
}

function cleanupRealtime() {
  if (state.realtimeChannel && state.supabase) {
    state.supabase.removeChannel(state.realtimeChannel);
    state.realtimeChannel = null;
  }
}

// ----------------------------------------------------------------------------
// FILE D'ATTENTE HORS-LIGNE & GESTION DES CONFLITS
// ----------------------------------------------------------------------------

function getOfflineQueue() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.QUEUE) || '[]'); } catch (_) { return []; }
}

function setOfflineQueue(arr) {
  localStorage.setItem(STORAGE_KEYS.QUEUE, JSON.stringify(arr));
  updateSyncUI();
}

function getConflicts() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.CONFLICTS) || '[]'); } catch (_) { return []; }
}

function setConflicts(arr) {
  localStorage.setItem(STORAGE_KEYS.CONFLICTS, JSON.stringify(arr));
  updateSyncUI();
}

function enqueueOfflineOperation(rpcName, params, label) {
  const q = getOfflineQueue();
  q.push({
    id: generateUUID(),
    createdAt: new Date().toISOString(),
    rpcName,
    params,
    label
  });
  setOfflineQueue(q);
  showToast(`Hors ligne : "${label}" mis en file sécurisée`, 'warning');
}

async function processOfflineQueue() {
  if (state.isSyncing || !navigator.onLine || !state.supabase) return;
  const queue = getOfflineQueue();
  if (queue.length === 0) {
    updateSyncUI();
    return;
  }

  state.isSyncing = true;
  updateSyncUI();

  const remaining = [];
  const conflicts = getConflicts();
  let syncedCount = 0;

  for (const op of queue) {
    try {
      const { error } = await state.supabase.rpc(op.rpcName, op.params);
      if (error) {
        const msg = error.message || '';
        const isNetwork = msg.toLowerCase().includes('fetch') || msg.toLowerCase().includes('network');
        if (isNetwork) {
          remaining.push(op);
        } else {
          conflicts.push({ ...op, errorMessage: msg, failedAt: new Date().toISOString() });
        }
      } else {
        syncedCount += 1;
      }
    } catch (_) {
      remaining.push(op);
    }
  }

  setOfflineQueue(remaining);
  setConflicts(conflicts);
  state.isSyncing = false;

  if (syncedCount > 0) {
    showToast(`${syncedCount} opération(s) hors-ligne synchronisée(s)`, 'success');
    await fetchAllData();
    renderAll();
  }
  if (conflicts.length > 0) {
    showToast(`${conflicts.length} conflit(s) de synchronisation à vérifier`, 'error');
  }
  updateSyncUI();
}

function updateSyncUI() {
  const pill = $('btn-sync-status');
  const label = $('sync-label');
  const queue = getOfflineQueue();
  const conflicts = getConflicts();

  pill.classList.remove('online', 'offline', 'syncing');
  if (state.isSyncing) {
    pill.classList.add('syncing');
    label.textContent = 'Synchro…';
  } else if (!navigator.onLine) {
    pill.classList.add('offline');
    label.textContent = 'Hors ligne';
  } else {
    pill.classList.add('online');
    label.textContent = 'Temps réel';
  }

  const offBanner = $('offline-banner');
  if (!navigator.onLine || queue.length > 0) {
    offBanner.classList.remove('hidden');
    $('offline-banner-text').textContent = !navigator.onLine
      ? `Hors ligne — ${queue.length} opération(s) en attente`
      : `${queue.length} opération(s) en attente de synchronisation`;
  } else {
    offBanner.classList.add('hidden');
  }

  const confBanner = $('conflict-banner');
  if (conflicts.length > 0) {
    confBanner.classList.remove('hidden');
    $('conflict-banner-text').textContent = `${conflicts.length} conflit(s) détecté(s) lors de la synchronisation`;
  } else {
    confBanner.classList.add('hidden');
  }
}

// ----------------------------------------------------------------------------
// MOTEUR COMPTABLE & FIFO CLIENT (MIROIR EXACT DE POSTGRESQL)
// ----------------------------------------------------------------------------

function computeAccounting(period = 'all') {
  const catMap = getCategoryMap();

  const activeLotsAll = state.data.lots.filter((l) => !l.is_cancelled);
  const activeSalesAll = state.data.sales.filter((s) => !s.is_cancelled);
  const activeReturnsAll = state.data.returns;
  const activeExpensesAll = state.data.expenses.filter((e) => !e.is_cancelled);

  const periodLots = activeLotsAll.filter((l) => isDateInPeriod(l.purchase_date, period));
  const periodSales = activeSalesAll.filter((s) => isDateInPeriod(s.sold_at, period));
  const periodReturns = activeReturnsAll.filter((r) => isDateInPeriod(r.created_at, period));
  const periodOpExpenses = activeExpensesAll.filter(
    (e) => e.expense_scope === 'OPERATING' && isDateInPeriod(e.expense_date, period)
  );
  const periodAllExpenses = activeExpensesAll.filter((e) => isDateInPeriod(e.expense_date, period));

  const investment = periodLots.reduce((acc, l) => acc + Number(l.total_procurement_cost), 0);
  const stockValue = activeLotsAll.reduce((acc, l) => acc + (Number(l.remaining_qty) * Number(l.real_unit_cost)), 0);
  const potentialRevenueStock = activeLotsAll.reduce((acc, l) => {
    const sp = Number(catMap[l.category_code]?.selling_price || 0);
    return acc + (Number(l.remaining_qty) * sp);
  }, 0);

  const grossSalesRev = periodSales.reduce((acc, s) => acc + Number(s.total_amount), 0);
  const returnsRefund = periodReturns.reduce((acc, r) => acc + Number(r.refund_amount), 0);
  const revenue = grossSalesRev - returnsRefund;

  const grossCogs = periodSales.reduce((acc, s) => acc + Number(s.total_cogs), 0);
  const returnsCost = periodReturns.reduce((acc, r) => acc + Number(r.cost_restored), 0);
  const cogs = grossCogs - returnsCost;

  const operatingExpenses = periodOpExpenses.reduce((acc, e) => acc + Number(e.amount), 0);
  const totalLoggedExpenses = periodAllExpenses.reduce((acc, e) => acc + Number(e.amount), 0);

  const realizedProfit = revenue - cogs - operatingExpenses;
  const remainingPotentialProfit = potentialRevenueStock - stockValue;
  const totalPotentialProfit = realizedProfit + remainingPotentialProfit;

  const totalBoughtPeriod = periodLots.reduce((acc, l) => acc + Number(l.initial_qty), 0);
  const totalSoldPeriod = periodSales.reduce((acc, s) => acc + Number(s.quantity), 0)
    - periodReturns.reduce((acc, r) => acc + Number(r.quantity), 0);
  const totalRemainingStock = activeLotsAll.reduce((acc, l) => acc + Number(l.remaining_qty), 0);

  const byCategory = {};
  CAT_ORDER.forEach((code) => {
    const cat = catMap[code] || { code, label: code, selling_price: 0 };
    const sp = Number(cat.selling_price || 0);
    const cLotsAll = activeLotsAll.filter((l) => l.category_code === code);
    const cSalesAll = activeSalesAll.filter((s) => s.category_code === code);
    const cReturnsAll = activeReturnsAll.filter((r) => r.category_code === code);

    const cLotsPeriod = periodLots.filter((l) => l.category_code === code);
    const cSalesPeriod = periodSales.filter((s) => s.category_code === code);
    const cReturnsPeriod = periodReturns.filter((r) => r.category_code === code);

    const entriesAll = cLotsAll.reduce((a, l) => a + Number(l.initial_qty), 0);
    const exitsAll = cSalesAll.reduce((a, s) => a + Number(s.quantity), 0);
    const returnsQtyAll = cReturnsAll.reduce((a, r) => a + Number(r.quantity), 0);
    const currentStock = cLotsAll.reduce((a, l) => a + Number(l.remaining_qty), 0);
    const catStockVal = cLotsAll.reduce((a, l) => a + Number(l.remaining_qty) * Number(l.real_unit_cost), 0);
    const catPotRev = currentStock * sp;
    const catPotProfit = catPotRev - catStockVal;
    const catAvgUnitCost = currentStock > 0 ? catStockVal / currentStock : 0;

    const catRevPeriod = cSalesPeriod.reduce((a, s) => a + Number(s.total_amount), 0)
      - cReturnsPeriod.reduce((a, r) => a + Number(r.refund_amount), 0);
    const catCogsPeriod = cSalesPeriod.reduce((a, s) => a + Number(s.total_cogs), 0)
      - cReturnsPeriod.reduce((a, r) => a + Number(r.cost_restored), 0);
    const catProfitPeriod = catRevPeriod - catCogsPeriod;
    const catSoldPeriod = cSalesPeriod.reduce((a, s) => a + Number(s.quantity), 0)
      - cReturnsPeriod.reduce((a, r) => a + Number(r.quantity), 0);
    const catBoughtPeriod = cLotsPeriod.reduce((a, l) => a + Number(l.initial_qty), 0);
    const catShippingPeriod = cLotsPeriod.reduce((a, l) => a + Number(l.shipping_cost) + Number(l.other_procurement_cost), 0);

    byCategory[code] = {
      code,
      label: cat.label,
      sellingPrice: sp,
      entriesAll,
      exitsAll,
      returnsQtyAll,
      currentStock,
      stockValue: catStockVal,
      potentialRevenue: catPotRev,
      remainingPotentialProfit: catPotProfit,
      avgUnitCost: catAvgUnitCost,
      boughtPeriod: catBoughtPeriod,
      soldPeriod: catSoldPeriod,
      revenuePeriod: catRevPeriod,
      cogsPeriod: catCogsPeriod,
      realizedProfitPeriod: catProfitPeriod,
      procurementFeesPeriod: catShippingPeriod
    };
  });

  const ranking = state.data.profiles.map((prof) => {
    const pSales = periodSales.filter((s) => s.sold_by === prof.id);
    const saleIds = new Set(pSales.map((s) => s.id));
    const pReturns = periodReturns.filter((r) => saleIds.has(r.sale_id));

    const qty = pSales.reduce((a, s) => a + Number(s.quantity), 0)
      - pReturns.reduce((a, r) => a + Number(r.quantity), 0);
    const ca = pSales.reduce((a, s) => a + Number(s.total_amount), 0)
      - pReturns.reduce((a, r) => a + Number(r.refund_amount), 0);
    const profit = pSales.reduce((a, s) => a + Number(s.realized_profit), 0)
      - pReturns.reduce((a, r) => a + Number(r.profit_impact), 0);

    return {
      id: prof.id,
      name: prof.full_name,
      role: prof.role,
      salesCount: pSales.length,
      qty,
      revenue: ca,
      profit
    };
  }).sort((a, b) => b.revenue - a.revenue || b.qty - a.qty);

  return {
    investment,
    stockValue,
    potentialRevenueStock,
    revenue,
    cogs,
    operatingExpenses,
    totalLoggedExpenses,
    realizedProfit,
    remainingPotentialProfit,
    totalPotentialProfit,
    totalBoughtPeriod,
    totalSoldPeriod,
    totalRemainingStock,
    byCategory,
    ranking,
    periodLots,
    periodSales,
    periodReturns,
    periodOpExpenses
  };
}

function previewFifoSale(categoryCode, quantity, modelName = '') {
  const cat = getCategoryMap()[categoryCode];
  const baseUnitPrice = Number(cat?.selling_price || 0);
  const isWholesale = quantity >= WHOLESALE_MIN_QTY;
  const discountPercent = isWholesale ? 10 : 0;
  const unitPrice = Math.round(baseUnitPrice * (1 - (discountPercent / 100)) * 100) / 100;
  const filterModel = (modelName || '').trim().toLowerCase();

  const matchingLots = state.data.lots
    .filter((l) => !l.is_cancelled && Number(l.remaining_qty) > 0 && l.category_code === categoryCode)
    .filter((l) => !filterModel || l.model_name.toLowerCase() === filterModel)
    .sort((a, b) => a.purchase_date.localeCompare(b.purchase_date) || a.created_at.localeCompare(b.created_at));

  const available = matchingLots.reduce((acc, l) => acc + Number(l.remaining_qty), 0);
  const allCatLots = state.data.lots.filter((l) => !l.is_cancelled && Number(l.remaining_qty) > 0 && l.category_code === categoryCode);
  const catTotalStock = allCatLots.reduce((acc, l) => acc + Number(l.remaining_qty), 0);
  const catTotalStockValue = allCatLots.reduce((acc, l) => acc + Number(l.remaining_qty) * Number(l.real_unit_cost), 0);

  let rem = Math.max(0, Number(quantity || 0));
  let cogs = 0;

  if (rem > 0 && rem <= available) {
    for (const lot of matchingLots) {
      if (rem <= 0) break;
      const take = Math.min(Number(lot.remaining_qty), rem);
      cogs += take * Number(lot.real_unit_cost);
      rem -= take;
    }
  }

  const grossAmount = Math.round(quantity * baseUnitPrice * 100) / 100;
  const totalAmount = Math.round(quantity * unitPrice * 100) / 100;
  const discountAmount = Math.round((grossAmount - totalAmount) * 100) / 100;
  const profit = totalAmount - cogs;
  const newCatStock = Math.max(0, catTotalStock - quantity);
  const newCatStockValue = Math.max(0, catTotalStockValue - cogs);
  const newCatPotentialProfit = (newCatStock * baseUnitPrice) - newCatStockValue;

  return {
    available,
    baseUnitPrice,
    unitPrice,
    isWholesale,
    discountPercent,
    grossAmount,
    discountAmount,
    totalAmount,
    cogs,
    profit,
    newCatStock,
    newCatPotentialProfit,
    valid: quantity > 0 && quantity <= available
  };
}

// ----------------------------------------------------------------------------
// RENDU DES VUES
// ----------------------------------------------------------------------------

function renderAll() {
  if (!state.profile) return;
  renderDashboard();
  renderSaleView();
  renderStockView();
  renderOperationsView();
  renderReportsView();
}

function renderDashboard() {
  const m = computeAccounting(state.dashboardPeriod);
  $('ranking-period-badge').textContent = periodLabel(state.dashboardPeriod);

  const profitClass = m.realizedProfit >= 0 ? 'text-green' : 'text-red';
  const profitAccent = m.realizedProfit >= 0 ? 'accent-green' : 'accent-red';

  const kpis = [
    { label: 'Investissement total', value: fmtFCFA(m.investment), sub: `${fmtInt(m.totalBoughtPeriod)} maillots achetés`, accent: 'accent-blue' },
    { label: "Chiffre d'affaires réalisé", value: fmtFCFA(m.revenue), sub: `${fmtInt(m.totalSoldPeriod)} maillots vendus`, accent: 'accent-blue' },
    { label: 'Bénéfice réalisé net', value: fmtFCFA(m.realizedProfit), sub: `CMV: ${fmtFCFA(m.cogs)}`, accent: profitAccent, valClass: profitClass },
    { label: 'Bénéfice potentiel restant', value: fmtFCFA(m.remainingPotentialProfit), sub: `Total potentiel: ${fmtFCFA(m.totalPotentialProfit)}`, accent: 'accent-green', valClass: 'text-green' },
    { label: 'Valeur actuelle du stock', value: fmtFCFA(m.stockValue), sub: `${fmtInt(m.totalRemainingStock)} maillots disponibles`, accent: 'accent-orange' },
    { label: "Dépenses d'exploitation", value: fmtFCFA(m.operatingExpenses), sub: `Total saisi: ${fmtFCFA(m.totalLoggedExpenses)}`, accent: 'accent-red' }
  ];

  $('dashboard-kpis').innerHTML = kpis.map((k) => `
    <div class="kpi-card ${k.accent}">
      <div class="kpi-label">${escapeHtml(k.label)}</div>
      <div class="kpi-value ${k.valClass || ''}">${escapeHtml(k.value)}</div>
      <div class="kpi-sub">${escapeHtml(k.sub)}</div>
    </div>
  `).join('');

  $('dashboard-categories').innerHTML = CAT_ORDER.map((code) => {
    const c = m.byCategory[code];
    const stockBadge = c.currentStock === 0
      ? '<span class="badge-red">Rupture</span>'
      : c.currentStock <= 5
        ? '<span class="badge-orange">Stock faible</span>'
        : '<span class="badge-green">En stock</span>';

    return `
      <div class="cat-card">
        <div class="cat-card-top">
          <div>
            <div class="cat-name">${escapeHtml(c.label)}</div>
            ${stockBadge}
          </div>
          <div class="cat-price">${fmtFCFA(c.sellingPrice)}</div>
        </div>
        <div class="cat-stats">
          <div class="cat-stat-item"><span>Disponible</span><strong>${fmtInt(c.currentStock)} u.</strong></div>
          <div class="cat-stat-item"><span>Vendus (${periodLabel(state.dashboardPeriod)})</span><strong>${fmtInt(c.soldPeriod)} u.</strong></div>
          <div class="cat-stat-item"><span>Valeur stock</span><strong>${fmtFCFA(c.stockValue)}</strong></div>
          <div class="cat-stat-item"><span>Coût réel moyen</span><strong>${fmtFCFA(c.avgUnitCost)}</strong></div>
          <div class="cat-stat-item"><span>Bénéfice réalisé</span><strong class="text-green">${fmtFCFA(c.realizedProfitPeriod)}</strong></div>
          <div class="cat-stat-item"><span>Bénéfice pot. restant</span><strong class="text-blue">${fmtFCFA(c.remainingPotentialProfit)}</strong></div>
        </div>
      </div>
    `;
  }).join('');

  $('dashboard-ranking').innerHTML = m.ranking.length
    ? m.ranking.map((r, idx) => `
      <div class="rank-item">
        <div class="rank-left">
          <div class="rank-pos ${idx === 0 ? 'top1' : ''}">${idx + 1}</div>
          <div>
            <div class="tx-title">${escapeHtml(r.name)}</div>
            <div class="tx-meta">${fmtInt(r.qty)} maillots • ${fmtInt(r.salesCount)} vente(s)</div>
          </div>
        </div>
        <div class="tx-right">
          <div class="tx-amount">${fmtFCFA(r.revenue)}</div>
          <div class="tx-meta text-green">Bén. ${fmtFCFA(r.profit)}</div>
        </div>
      </div>
    `).join('')
    : '<p class="muted">Aucun associé enregistré.</p>';

  const recentSales = state.data.sales.filter((s) => !s.is_cancelled).slice(0, 6);
  const catMap = getCategoryMap();
  $('dashboard-recent-sales').innerHTML = recentSales.length
    ? recentSales.map((s) => `
      <div class="tx-item">
        <div class="tx-main">
          <div class="tx-title">${escapeHtml(catMap[s.category_code]?.label || s.category_code)} × ${s.quantity} ${Number(s.discount_percent || 0) > 0 ? `<span class="badge-orange">Gros −${Math.round(Number(s.discount_percent))}%</span>` : ''}</div>
          <div class="tx-meta">${escapeHtml(s.model_name || 'FIFO auto')} • ${escapeHtml(getProfileName(s.sold_by))} • ${fmtDateTime(s.sold_at)}</div>
        </div>
        <div class="tx-right">
          <div class="tx-amount">${fmtFCFA(s.total_amount)}</div>
          <div class="tx-meta text-green">+${fmtFCFA(s.realized_profit)}</div>
        </div>
      </div>
    `).join('')
    : '<p class="muted">Aucune vente enregistrée.</p>';

  const recentLots = [...state.data.lots].filter((l) => !l.is_cancelled)
    .sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 6);
  $('dashboard-recent-purchases').innerHTML = recentLots.length
    ? recentLots.map((l) => `
      <div class="tx-item">
        <div class="tx-main">
          <div class="tx-title">${escapeHtml(catMap[l.category_code]?.label || l.category_code)} — ${escapeHtml(l.model_name)}</div>
          <div class="tx-meta">${l.initial_qty} achetés (${l.remaining_qty} rest.) • Coût réel ${fmtFCFA(l.real_unit_cost)}/u • ${fmtDate(l.purchase_date)}</div>
        </div>
        <div class="tx-right">
          <div class="tx-amount">${fmtFCFA(l.total_procurement_cost)}</div>
          <div class="tx-meta">${escapeHtml(getProfileName(l.created_by))}</div>
        </div>
      </div>
    `).join('')
    : '<p class="muted">Aucun achat enregistré.</p>';

  renderCharts(m);
}

function renderCharts(m) {
  if (typeof window.Chart === 'undefined') return;

  const dailyMap = {};
  m.periodSales.forEach((s) => {
    const key = state.dashboardPeriod === 'year' || state.dashboardPeriod === 'all'
      ? s.sold_at.slice(0, 7)
      : s.sold_at.slice(0, 10);
    dailyMap[key] = (dailyMap[key] || 0) + Number(s.total_amount);
  });
  const labels = Object.keys(dailyMap).sort();
  const salesValues = labels.map((k) => dailyMap[k]);

  if (state.charts.sales) state.charts.sales.destroy();
  state.charts.sales = new Chart($('chart-sales'), {
    type: 'line',
    data: {
      labels: labels.length ? labels : ['Aucune donnée'],
      datasets: [{
        label: 'Ventes (FCFA)',
        data: salesValues.length ? salesValues : [0],
        borderColor: '#3b82f6',
        backgroundColor: 'rgba(59, 130, 246, 0.18)',
        fill: true,
        tension: 0.3
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,0.08)' } },
        y: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,0.08)' } }
      }
    }
  });

  const catLabels = CAT_ORDER.map((c) => m.byCategory[c].label);
  const catProfits = CAT_ORDER.map((c) => Math.round(m.byCategory[c].realizedProfitPeriod));
  const catCogs = CAT_ORDER.map((c) => Math.round(m.byCategory[c].cogsPeriod));

  if (state.charts.profits) state.charts.profits.destroy();
  state.charts.profits = new Chart($('chart-profits'), {
    type: 'bar',
    data: {
      labels: catLabels,
      datasets: [
        { label: 'Bénéfice réalisé', data: catProfits, backgroundColor: '#10b981', borderRadius: 6 },
        { label: 'Coût marchandises', data: catCogs, backgroundColor: '#3b82f6', borderRadius: 6 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: '#cbd5e1', boxWidth: 12 } } },
      scales: {
        x: { ticks: { color: '#94a3b8' }, grid: { display: false } },
        y: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,0.08)' } }
      }
    }
  });
}

// ----------------------------------------------------------------------------
// VUE VENTE RAPIDE
// ----------------------------------------------------------------------------

function renderSaleView() {
  const m = computeAccounting('all');
  const picker = $('sale-category-picker');

  picker.innerHTML = CAT_ORDER.map((code) => {
    const c = m.byCategory[code];
    const selected = state.selectedSaleCategory === code ? 'selected' : '';
    const oos = c.currentStock <= 0 ? 'out-of-stock' : '';
    return `
      <button type="button" class="sale-cat-btn ${selected} ${oos}" data-sale-cat="${code}">
        <div class="sale-cat-title">${escapeHtml(c.label)}</div>
        <div class="sale-cat-price">${fmtFCFA(c.sellingPrice)}</div>
        <div class="sale-cat-stock">${fmtInt(c.currentStock)} dispo</div>
      </button>
    `;
  }).join('');

  populateSaleModelsDropdown();
  updateSalePreview();
}

function populateSaleModelsDropdown() {
  const select = $('sale-model-select');
  const prev = select.value;
  const activeLots = state.data.lots.filter(
    (l) => !l.is_cancelled && Number(l.remaining_qty) > 0 && l.category_code === state.selectedSaleCategory
  );

  const modelTotals = {};
  activeLots.forEach((l) => {
    modelTotals[l.model_name] = (modelTotals[l.model_name] || 0) + Number(l.remaining_qty);
  });

  const options = ['<option value="">Tous modèles disponibles (FIFO auto)</option>'];
  Object.entries(modelTotals).sort((a, b) => a[0].localeCompare(b[0])).forEach(([name, qty]) => {
    options.push(`<option value="${escapeHtml(name)}">${escapeHtml(name)} (${qty} dispo)</option>`);
  });

  select.innerHTML = options.join('');
  if (prev && modelTotals[prev]) select.value = prev;
}

function updateSalePreview() {
  const qtyInput = $('sale-qty');
  const qty = Math.max(1, parseInt(qtyInput.value, 10) || 1);
  const model = $('sale-model-select').value;
  const p = previewFifoSale(state.selectedSaleCategory, qty, model);

  $('sale-stock-hint').innerHTML = p.available > 0
    ? `Stock disponible : <strong class="${p.available <= 5 ? 'text-orange' : 'text-green'}">${fmtInt(p.available)} maillot(s)</strong>`
    : '<strong class="text-red">Rupture de stock sur cette sélection</strong>';

  $('preview-wholesale-banner').classList.toggle('hidden', !p.isWholesale);
  $('preview-discount-row').classList.toggle('hidden', !p.isWholesale);
  $('preview-unit-price').textContent = p.isWholesale
    ? `${fmtFCFA(p.unitPrice)} (au lieu de ${fmtFCFA(p.baseUnitPrice)})`
    : fmtFCFA(p.unitPrice);
  $('preview-discount-amount').textContent = `−${fmtFCFA(p.discountAmount)}`;
  $('preview-total-amount').textContent = fmtFCFA(p.totalAmount);
  $('preview-cogs').textContent = p.valid ? fmtFCFA(p.cogs) : '—';
  $('preview-profit').textContent = p.valid ? fmtFCFA(p.profit) : '—';
  $('preview-profit').className = p.profit >= 0 ? 'text-green' : 'text-red';
  $('preview-new-stock').textContent = p.valid ? `${fmtInt(p.newCatStock)} maillot(s)` : 'Stock insuffisant';
  $('preview-new-pot-profit').textContent = p.valid ? fmtFCFA(p.newCatPotentialProfit) : '—';

  $('btn-submit-sale').disabled = !p.valid;
}

// ----------------------------------------------------------------------------
// VUE STOCK PERMANENT
// ----------------------------------------------------------------------------

function renderStockView() {
  const m = computeAccounting('all');
  const catMap = getCategoryMap();

  $('stock-category-cards').innerHTML = CAT_ORDER.map((code) => {
    const c = m.byCategory[code];
    return `
      <div class="card">
        <div class="cat-card-top">
          <div class="cat-name">${escapeHtml(c.label)}</div>
          <span class="cat-price">${fmtFCFA(c.sellingPrice)} / u</span>
        </div>
        <div class="cat-stats">
          <div class="cat-stat-item"><span>Entrées totales</span><strong>${fmtInt(c.entriesAll)}</strong></div>
          <div class="cat-stat-item"><span>Sorties (ventes)</span><strong>${fmtInt(c.exitsAll)}</strong></div>
          <div class="cat-stat-item"><span>Retours</span><strong>${fmtInt(c.returnsQtyAll)}</strong></div>
          <div class="cat-stat-item"><span>Stock actuel</span><strong class="${c.currentStock <= 5 ? 'text-orange' : 'text-green'}">${fmtInt(c.currentStock)}</strong></div>
          <div class="cat-stat-item"><span>Valeur coût d'achat</span><strong>${fmtFCFA(c.stockValue)}</strong></div>
          <div class="cat-stat-item"><span>Valeur vente pot.</span><strong>${fmtFCFA(c.potentialRevenue)}</strong></div>
        </div>
        <div class="divider"></div>
        <div class="summary-row">
          <span>Bénéfice potentiel restant</span>
          <strong class="text-green">${fmtFCFA(c.remainingPotentialProfit)}</strong>
        </div>
      </div>
    `;
  }).join('');

  const filterCat = $('stock-filter-cat').value;
  const activeLots = state.data.lots
    .filter((l) => !l.is_cancelled && Number(l.remaining_qty) > 0)
    .filter((l) => filterCat === 'ALL' || l.category_code === filterCat);

  const grouped = {};
  activeLots.forEach((l) => {
    const k = `${l.category_code}__${l.model_name}`;
    if (!grouped[k]) {
      grouped[k] = {
        catCode: l.category_code,
        catLabel: catMap[l.category_code]?.label || l.category_code,
        sellingPrice: Number(catMap[l.category_code]?.selling_price || 0),
        model: l.model_name,
        qty: 0,
        value: 0
      };
    }
    grouped[k].qty += Number(l.remaining_qty);
    grouped[k].value += Number(l.remaining_qty) * Number(l.real_unit_cost);
  });

  const modelRows = Object.values(grouped).sort((a, b) => b.qty - a.qty);
  $('stock-models-tbody').innerHTML = modelRows.length
    ? modelRows.map((r) => {
      const avg = r.qty > 0 ? r.value / r.qty : 0;
      const pot = (r.qty * r.sellingPrice) - r.value;
      return `
        <tr>
          <td>${escapeHtml(r.catLabel)}</td>
          <td><strong>${escapeHtml(r.model)}</strong></td>
          <td class="num">${fmtInt(r.qty)}</td>
          <td class="num">${fmtFCFA(avg)}</td>
          <td class="num">${fmtFCFA(r.value)}</td>
          <td class="num text-green">${fmtFCFA(pot)}</td>
        </tr>
      `;
    }).join('')
    : '<tr><td colspan="6" class="muted">Aucun stock disponible.</td></tr>';

  $('stock-lots-tbody').innerHTML = activeLots.length
    ? activeLots.map((l) => `
      <tr>
        <td>${fmtDate(l.purchase_date)}</td>
        <td><strong>${escapeHtml(catMap[l.category_code]?.label || l.category_code)}</strong><br><span class="muted">${escapeHtml(l.model_name)}</span></td>
        <td class="num">${l.remaining_qty} / ${l.initial_qty}</td>
        <td class="num">${fmtFCFA(l.real_unit_cost)}</td>
        <td class="num">${fmtFCFA(Number(l.remaining_qty) * Number(l.real_unit_cost))}</td>
      </tr>
    `).join('')
    : '<tr><td colspan="5" class="muted">Aucun lot actif.</td></tr>';
}

// ----------------------------------------------------------------------------
// VUE OPÉRATIONS
// ----------------------------------------------------------------------------

function renderOperationsView() {
  const catMap = getCategoryMap();
  const admin = isAdmin();

  updatePurchasePreview();

  const sortedLots = [...state.data.lots].sort((a, b) => b.created_at.localeCompare(a.created_at));
  $('purchases-list').innerHTML = sortedLots.length
    ? sortedLots.map((l) => {
      const canCancel = admin && !l.is_cancelled && Number(l.remaining_qty) === Number(l.initial_qty);
      return `
        <div class="tx-item ${l.is_cancelled ? 'tx-cancelled' : ''}">
          <div class="tx-main">
            <div class="tx-title">${escapeHtml(catMap[l.category_code]?.label || l.category_code)} — ${escapeHtml(l.model_name)}</div>
            <div class="tx-meta">
              ${l.initial_qty} u. (${l.remaining_qty} rest.) • PU ${fmtFCFA(l.unit_purchase_price)} • Coût réel ${fmtFCFA(l.real_unit_cost)}/u
              ${l.supplier ? `• ${escapeHtml(l.supplier)}` : ''} • ${fmtDate(l.purchase_date)}
            </div>
            ${l.is_cancelled ? `<div class="tx-meta text-red">Annulé : ${escapeHtml(l.cancellation_reason || '')}</div>` : ''}
          </div>
          <div class="tx-right">
            <div class="tx-amount">${fmtFCFA(l.total_procurement_cost)}</div>
            ${canCancel ? `<div class="tx-actions"><button type="button" class="btn btn-xs btn-danger" data-cancel-lot="${l.id}">Annuler</button></div>` : ''}
          </div>
        </div>
      `;
    }).join('')
    : '<p class="muted">Aucun achat enregistré.</p>';

  const untouchedLots = sortedLots.filter((l) => !l.is_cancelled && Number(l.remaining_qty) === Number(l.initial_qty));
  $('exp-lot').innerHTML = untouchedLots.length
    ? untouchedLots.map((l) => `<option value="${l.id}">${fmtDate(l.purchase_date)} — ${escapeHtml(catMap[l.category_code]?.label)} ${escapeHtml(l.model_name)} (${l.initial_qty} u.)</option>`).join('')
    : '<option value="">Aucun lot non entamé disponible</option>';

  $('expenses-list').innerHTML = state.data.expenses.length
    ? state.data.expenses.map((e) => {
      const scopeTag = e.expense_scope === 'OPERATING'
        ? '<span class="badge-red">Exploitation</span>'
        : '<span class="badge-orange">Incorporé au lot</span>';
      return `
        <div class="tx-item ${e.is_cancelled ? 'tx-cancelled' : ''}">
          <div class="tx-main">
            <div class="tx-title">${escapeHtml(e.description)} ${scopeTag}</div>
            <div class="tx-meta">${escapeHtml(e.expense_category)} • ${fmtDate(e.expense_date)} • ${escapeHtml(getProfileName(e.created_by))}</div>
            ${e.is_cancelled ? `<div class="tx-meta text-red">Annulée : ${escapeHtml(e.cancellation_reason || '')}</div>` : ''}
          </div>
          <div class="tx-right">
            <div class="tx-amount text-red">-${fmtFCFA(e.amount)}</div>
            ${admin && !e.is_cancelled ? `<div class="tx-actions"><button type="button" class="btn btn-xs btn-outline" data-cancel-exp="${e.id}">Annuler</button></div>` : ''}
          </div>
        </div>
      `;
    }).join('')
    : '<p class="muted">Aucune dépense enregistrée.</p>';

  const histFilter = $('history-scope-filter').value;
  const filteredSales = state.data.sales.filter((s) => histFilter === 'ALL' || s.sold_by === state.profile.id);
  const returnsBySale = {};
  state.data.returns.forEach((r) => {
    returnsBySale[r.sale_id] = (returnsBySale[r.sale_id] || 0) + Number(r.quantity);
  });

  $('sales-history-list').innerHTML = filteredSales.length
    ? filteredSales.map((s) => {
      const returnedQty = returnsBySale[s.id] || 0;
      const remainingReturnable = Number(s.quantity) - returnedQty;
      return `
        <div class="tx-item ${s.is_cancelled ? 'tx-cancelled' : ''}">
          <div class="tx-main">
            <div class="tx-title">
              ${escapeHtml(catMap[s.category_code]?.label || s.category_code)} × ${s.quantity}
              ${Number(s.discount_percent || 0) > 0 ? `<span class="badge-orange">Gros −${Math.round(Number(s.discount_percent))}%</span>` : ''}
              ${returnedQty > 0 ? `<span class="badge-red">Retourné: ${returnedQty}</span>` : ''}
            </div>
            <div class="tx-meta">${escapeHtml(s.model_name || 'FIFO auto')} • ${escapeHtml(getProfileName(s.sold_by))} • ${fmtDateTime(s.sold_at)}</div>
            <div class="tx-meta">CMV : ${fmtFCFA(s.total_cogs)} • Bénéfice : <span class="text-green">${fmtFCFA(s.realized_profit)}</span></div>
            ${s.is_cancelled ? `<div class="tx-meta text-red">Annulée : ${escapeHtml(s.cancellation_reason || '')}</div>` : ''}
          </div>
          <div class="tx-right">
            <div class="tx-amount">${fmtFCFA(s.total_amount)}</div>
            ${admin && !s.is_cancelled ? `
              <div class="tx-actions">
                ${remainingReturnable > 0 ? `<button type="button" class="btn btn-xs btn-warning" data-return-sale="${s.id}" data-max-ret="${remainingReturnable}">Retour</button>` : ''}
                ${returnedQty === 0 ? `<button type="button" class="btn btn-xs btn-danger" data-cancel-sale="${s.id}">Annuler</button>` : ''}
              </div>
            ` : ''}
          </div>
        </div>
      `;
    }).join('')
    : '<p class="muted">Aucune vente enregistrée.</p>';

  $('audit-log-list').innerHTML = state.data.auditLogs.length
    ? state.data.auditLogs.slice(0, 60).map((a) => `
      <div class="tx-item">
        <div class="tx-main">
          <div class="tx-title">${escapeHtml(a.action)} <span class="badge-subtle">${escapeHtml(a.entity_type)}</span></div>
          <div class="tx-meta">${escapeHtml(getProfileName(a.actor_id))} • ${fmtDateTime(a.created_at)}</div>
          ${a.reason ? `<div class="tx-meta">${escapeHtml(a.reason)}</div>` : ''}
        </div>
      </div>
    `).join('')
    : `<p class="muted">Aucune entrée dans le journal d'audit.</p>`;

  if (admin) {
    $('admin-prices-list').innerHTML = CAT_ORDER.map((code) => {
      const c = catMap[code];
      if (!c) return '';
      return `
        <div class="tx-item">
          <div class="tx-main">
            <div class="tx-title">${escapeHtml(c.label)}</div>
            <div class="tx-meta">Tarif actuel : ${fmtFCFA(c.selling_price)}</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <input type="number" min="100" step="100" value="${Number(c.selling_price)}" id="price-input-${code}" style="width:110px;padding:8px;" />
            <button type="button" class="btn btn-xs btn-primary" data-save-price="${code}">Enregistrer</button>
          </div>
        </div>
      `;
    }).join('');

    $('accounts-count-badge').textContent = `${state.data.profiles.length} / 5`;
    $('admin-accounts-list').innerHTML = state.data.profiles.map((p) => `
      <div class="tx-item">
        <div class="tx-main">
          <div class="tx-title">${escapeHtml(p.full_name)} ${p.role === 'ADMIN' ? '<span class="badge-green">Admin</span>' : '<span class="badge-subtle">Vendeur</span>'}</div>
          <div class="tx-meta">${escapeHtml(p.email)} • @${escapeHtml(p.username)} • ${p.is_active ? 'Actif' : 'Désactivé'}</div>
        </div>
        <div class="tx-right">
          <button type="button" class="btn btn-xs btn-outline" data-edit-profile="${p.id}">Gérer</button>
        </div>
      </div>
    `).join('');
  }
}

function updatePurchasePreview() {
  const qty = Math.max(0, parseInt($('pur-qty').value, 10) || 0);
  const unitPrice = Math.max(0, Number($('pur-unit-price').value || 0));
  const shipping = Math.max(0, Number($('pur-shipping').value || 0));
  const other = Math.max(0, Number($('pur-other').value || 0));
  const catCode = $('pur-category').value;
  const sellPrice = Number(getCategoryMap()[catCode]?.selling_price || 0);

  const merch = qty * unitPrice;
  const total = merch + shipping + other;
  const realUnit = qty > 0 ? total / qty : 0;
  const potProfit = qty > 0 ? (qty * sellPrice) - total : 0;

  $('calc-pur-merch').textContent = fmtFCFA(merch);
  $('calc-pur-total').textContent = fmtFCFA(total);
  $('calc-pur-unit').textContent = fmtFCFA(realUnit);
  $('calc-pur-pot').textContent = fmtFCFA(potProfit);
  $('calc-pur-pot').className = potProfit >= 0 ? 'text-green' : 'text-red';
}

// ----------------------------------------------------------------------------
// VUE RAPPORTS & EXPORTS
// ----------------------------------------------------------------------------

function renderReportsView() {
  const type = $('report-type').value;
  const period = $('report-period').value;
  const m = computeAccounting(period);
  const catMap = getCategoryMap();

  let title = '';
  let headers = [];
  let rows = [];

  if (type === 'profits') {
    title = `Rapport des bénéfices (${periodLabel(period)})`;
    headers = ['Indicateur comptable', 'Montant / Valeur'];
    rows = [
      ['A. Investissement total (Achats + frais appro.)', fmtFCFA(m.investment)],
      ['B. Valeur actuelle du stock (Coût réel disponible)', fmtFCFA(m.stockValue)],
      ["C. Chiffre d'affaires réalisé (net retours)", fmtFCFA(m.revenue)],
      ['Coût des marchandises vendues (FIFO)', fmtFCFA(m.cogs)],
      ["Charges d'exploitation (hors frais incorporés)", fmtFCFA(m.operatingExpenses)],
      ['D. Bénéfice réalisé net', fmtFCFA(m.realizedProfit)],
      ['E. Bénéfice potentiel restant du stock', fmtFCFA(m.remainingPotentialProfit)],
      ['F. Bénéfice potentiel total (D + E)', fmtFCFA(m.totalPotentialProfit)],
      ['G. Quantité totale restante en stock', `${fmtInt(m.totalRemainingStock)} maillots`]
    ];
  } else if (type === 'sales') {
    title = `Rapport des ventes (${periodLabel(period)})`;
    headers = ['Date', 'Associé', 'Catégorie', 'Modèle', 'Qté', 'PU appliqué', 'Remise', 'Montant', 'CMV FIFO', 'Bénéfice'];
    rows = m.periodSales.map((s) => [
      fmtDateTime(s.sold_at),
      getProfileName(s.sold_by),
      catMap[s.category_code]?.label || s.category_code,
      s.model_name || 'FIFO auto',
      s.quantity,
      Math.round(Number(s.unit_selling_price)),
      Number(s.discount_percent || 0) > 0 ? `−${Math.round(Number(s.discount_percent))}% (${fmtInt(s.discount_amount)})` : '0',
      Math.round(Number(s.total_amount)),
      Math.round(Number(s.total_cogs)),
      Math.round(Number(s.realized_profit))
    ]);
  } else if (type === 'purchases') {
    title = `Rapport des achats (${periodLabel(period)})`;
    headers = ['Date', 'Catégorie', 'Modèle', 'Fournisseur', 'Qté', 'Dispo', 'PA Unit.', 'Frais appro.', 'Coût réel u.', 'Total'];
    rows = m.periodLots.map((l) => [
      fmtDate(l.purchase_date),
      catMap[l.category_code]?.label || l.category_code,
      l.model_name,
      l.supplier || '—',
      l.initial_qty,
      l.remaining_qty,
      Math.round(Number(l.unit_purchase_price)),
      Math.round(Number(l.shipping_cost) + Number(l.other_procurement_cost)),
      Math.round(Number(l.real_unit_cost)),
      Math.round(Number(l.total_procurement_cost))
    ]);
  } else if (type === 'stock') {
    title = 'Rapport du stock permanent';
    headers = ['Catégorie', 'Entrées', 'Sorties', 'Retours', 'Stock actuel', 'Valeur achat', 'Valeur vente', 'Bénéfice pot.'];
    rows = CAT_ORDER.map((code) => {
      const c = m.byCategory[code];
      return [
        c.label,
        c.entriesAll,
        c.exitsAll,
        c.returnsQtyAll,
        c.currentStock,
        Math.round(c.stockValue),
        Math.round(c.potentialRevenue),
        Math.round(c.remainingPotentialProfit)
      ];
    });
  } else if (type === 'by_category') {
    title = `Rapport par catégorie (${periodLabel(period)})`;
    headers = ['Catégorie', 'Achetés', 'Vendus', 'Dispo', 'Prix vente', 'CA réalisé', 'Bénéfice réalisé', 'Bénéfice pot.'];
    rows = CAT_ORDER.map((code) => {
      const c = m.byCategory[code];
      return [
        c.label,
        c.boughtPeriod,
        c.soldPeriod,
        c.currentStock,
        Math.round(c.sellingPrice),
        Math.round(c.revenuePeriod),
        Math.round(c.realizedProfitPeriod),
        Math.round(c.remainingPotentialProfit)
      ];
    });
  } else if (type === 'by_associate') {
    title = `Rapport par associé (${periodLabel(period)})`;
    headers = ['Associé', 'Rôle', 'Nb Ventes', 'Maillots vendus', "Chiffre d'affaires", 'Bénéfice généré'];
    rows = m.ranking.map((r) => [
      r.name,
      r.role,
      r.salesCount,
      r.qty,
      Math.round(r.revenue),
      Math.round(r.profit)
    ]);
  } else if (type === 'monthly' || type === 'annual') {
    const sliceLen = type === 'monthly' ? 7 : 4;
    title = type === 'monthly' ? 'Bilan mensuel' : 'Bilan annuel';
    headers = ['Période', 'Investissement', 'CA réalisé', 'CMV FIFO', 'Charges expl.', 'Bénéfice net'];

    const buckets = {};
    const ensure = (k) => {
      if (!buckets[k]) buckets[k] = { inv: 0, rev: 0, cogs: 0, exp: 0 };
      return buckets[k];
    };

    state.data.lots.filter((l) => !l.is_cancelled).forEach((l) => {
      ensure(l.purchase_date.slice(0, sliceLen)).inv += Number(l.total_procurement_cost);
    });
    state.data.sales.filter((s) => !s.is_cancelled).forEach((s) => {
      const b = ensure(s.sold_at.slice(0, sliceLen));
      b.rev += Number(s.total_amount);
      b.cogs += Number(s.total_cogs);
    });
    state.data.returns.forEach((r) => {
      const b = ensure(r.created_at.slice(0, sliceLen));
      b.rev -= Number(r.refund_amount);
      b.cogs -= Number(r.cost_restored);
    });
    state.data.expenses.filter((e) => !e.is_cancelled && e.expense_scope === 'OPERATING').forEach((e) => {
      ensure(e.expense_date.slice(0, sliceLen)).exp += Number(e.amount);
    });

    rows = Object.keys(buckets).sort().reverse().map((k) => {
      const b = buckets[k];
      return [
        k,
        Math.round(b.inv),
        Math.round(b.rev),
        Math.round(b.cogs),
        Math.round(b.exp),
        Math.round(b.rev - b.cogs - b.exp)
      ];
    });
  }

  state.currentReport = { title, headers, rows };
  $('report-title').textContent = title;
  $('report-count').textContent = `${rows.length} ligne(s)`;

  $('report-thead').innerHTML = `<tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr>`;
  $('report-tbody').innerHTML = rows.length
    ? rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(typeof cell === 'number' ? fmtInt(cell) : cell)}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${headers.length}" class="muted">Aucune donnée pour cette période.</td></tr>`;
}

function exportReportCSV() {
  const { title, headers, rows } = state.currentReport;
  const csvEscape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [headers.map(csvEscape).join(';'), ...rows.map((r) => r.map(csvEscape).join(';'))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, `${slugify(title)}_${todayISO()}.csv`);
}

function exportReportExcel() {
  if (typeof window.XLSX === 'undefined') {
    showToast('Module Excel non chargé (connexion requise).', 'error');
    return;
  }
  const { title, headers, rows } = state.currentReport;
  const ws = window.XLSX.utils.aoa_to_sheet([headers, ...rows]);
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, 'Rapport');
  window.XLSX.writeFile(wb, `${slugify(title)}_${todayISO()}.xlsx`);
}

function exportReportPDF() {
  if (!window.jspdf || !window.jspdf.jsPDF) {
    showToast('Module PDF non chargé (connexion requise).', 'error');
    return;
  }
  const { title, headers, rows } = state.currentReport;
  const doc = new window.jspdf.jsPDF({ orientation: headers.length > 6 ? 'landscape' : 'portrait' });
  doc.setFontSize(14);
  doc.text('MAILLOT BUSINESS MANAGER', 14, 15);
  doc.setFontSize(11);
  doc.text(title, 14, 22);
  doc.setFontSize(9);
  doc.text(`Généré le ${new Date().toLocaleString('fr-FR')} par ${state.profile?.full_name || ''}`, 14, 28);

  doc.autoTable({
    startY: 33,
    head: [headers],
    body: rows.map((r) => r.map((c) => (typeof c === 'number' ? fmtInt(c) : String(c)))),
    styles: { fontSize: 8 },
    headStyles: { fillColor: [14, 23, 42] }
  });

  doc.save(`${slugify(title)}_${todayISO()}.pdf`);
}

function slugify(str) {
  return str.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ----------------------------------------------------------------------------
// MODALES
// ----------------------------------------------------------------------------

function openModal(title, html) {
  $('modal-title').textContent = title;
  $('modal-body').innerHTML = html;
  $('modal-overlay').classList.remove('hidden');
}

function closeModal() {
  $('modal-overlay').classList.add('hidden');
  $('modal-body').innerHTML = '';
}

function openConflictsModal() {
  const conflicts = getConflicts();
  if (!conflicts.length) {
    closeModal();
    return;
  }
  const html = `
    <div class="stack-md">
      ${conflicts.map((c) => `
        <div class="card" style="margin-bottom:0;">
          <div class="tx-title">${escapeHtml(c.label)}</div>
          <div class="tx-meta text-red">${escapeHtml(c.errorMessage)}</div>
          <div class="tx-meta">Créée le ${fmtDateTime(c.createdAt)}</div>
          <div class="tx-actions" style="margin-top:10px;">
            <button type="button" class="btn btn-xs btn-primary" data-retry-conflict="${c.id}">Réessayer</button>
            <button type="button" class="btn btn-xs btn-danger" data-drop-conflict="${c.id}">Supprimer</button>
          </div>
        </div>
      `).join('')}
    </div>
  `;
  openModal('Conflits de synchronisation', html);
}

// ----------------------------------------------------------------------------
// NAVIGATION & ÉVÉNEMENTS
// ----------------------------------------------------------------------------

function activateView(viewId) {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === viewId));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === viewId));
  if (viewId === 'view-dashboard') renderDashboard();
  if (viewId === 'view-sale') renderSaleView();
  if (viewId === 'view-stock') renderStockView();
  if (viewId === 'view-ops') renderOperationsView();
  if (viewId === 'view-reports') renderReportsView();
}

function activateSubtab(subviewId) {
  document.querySelectorAll('.subtab').forEach((b) => b.classList.toggle('active', b.dataset.subview === subviewId));
  document.querySelectorAll('.subview').forEach((v) => v.classList.toggle('active', v.id === subviewId));
}

function bindGlobalEvents() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('btn-install-pwa').classList.remove('hidden');
  });

  $('btn-install-pwa').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    $('btn-install-pwa').classList.add('hidden');
  });

  window.addEventListener('online', async () => {
    state.isOnline = true;
    updateSyncUI();
    showToast('Connexion rétablie — synchronisation en cours', 'info');
    await processOfflineQueue();
    await fetchAllData();
    renderAll();
  });

  window.addEventListener('offline', () => {
    state.isOnline = false;
    updateSyncUI();
    showToast('Connexion perdue — mode hors ligne temporaire actif', 'warning');
  });

  $('config-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('cfg-url').value.trim().replace(/\/$/, '');
    const key = $('cfg-key').value.trim();
    localStorage.setItem(STORAGE_KEYS.CFG, JSON.stringify({ url, key }));
    initSupabaseClient({ url, key });
    attachAuthListener();
    showLoginScreen();
    showToast('Base Supabase configurée', 'success');
  });

  $('btn-edit-supabase-cfg').addEventListener('click', showConfigScreen);

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('btn-login');
    const errBox = $('login-error');
    errBox.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Connexion…';

    try {
      const { data, error } = await state.supabase.auth.signInWithPassword({
        email: $('login-email').value.trim(),
        password: $('login-password').value
      });
      if (error) throw error;
      await onAuthenticated(data.session);
    } catch (err) {
      errBox.textContent = err.message || 'Identifiants incorrects.';
      errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Se connecter';
    }
  });

  $('btn-logout').addEventListener('click', async () => {
    await state.supabase.auth.signOut();
  });

  $('btn-sync-status').addEventListener('click', async () => {
    await processOfflineQueue();
    await fetchAllData();
    renderAll();
    showToast('Données actualisées', 'success');
  });
  $('btn-sync-now').addEventListener('click', processOfflineQueue);
  $('btn-open-conflicts').addEventListener('click', openConflictsModal);

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => activateView(btn.dataset.view));
  });

  document.querySelectorAll('.subtab').forEach((btn) => {
    btn.addEventListener('click', () => activateSubtab(btn.dataset.subview));
  });

  $('dashboard-period-filter').addEventListener('click', (e) => {
    const btn = e.target.closest('.pill');
    if (!btn) return;
    document.querySelectorAll('#dashboard-period-filter .pill').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    state.dashboardPeriod = btn.dataset.period;
    renderDashboard();
  });

  $('sale-category-picker').addEventListener('click', (e) => {
    const btn = e.target.closest('.sale-cat-btn');
    if (!btn) return;
    state.selectedSaleCategory = btn.dataset.saleCat;
    $('sale-qty').value = 1;
    renderSaleView();
  });

  $('sale-model-select').addEventListener('change', updateSalePreview);
  $('sale-qty').addEventListener('input', updateSalePreview);
  $('btn-qty-minus').addEventListener('click', () => {
    const v = Math.max(1, (parseInt($('sale-qty').value, 10) || 1) - 1);
    $('sale-qty').value = v;
    updateSalePreview();
  });
  $('btn-qty-plus').addEventListener('click', () => {
    const v = (parseInt($('sale-qty').value, 10) || 0) + 1;
    $('sale-qty').value = v;
    updateSalePreview();
  });

  $('sale-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const qty = parseInt($('sale-qty').value, 10);
    const model = $('sale-model-select').value || null;
    const catCode = state.selectedSaleCategory;
    const check = previewFifoSale(catCode, qty, model || '');
    if (!check.valid) {
      showToast('Quantité supérieure au stock disponible.', 'error');
      return;
    }

    const params = {
      p_category_code: catCode,
      p_quantity: qty,
      p_model_name: model,
      p_client_tx_id: generateUUID()
    };

    const btn = $('btn-submit-sale');
    btn.disabled = true;
    btn.textContent = 'Enregistrement…';

    try {
      if (!navigator.onLine) {
        enqueueOfflineOperation('record_sale_fifo', params, `Vente${qty >= WHOLESALE_MIN_QTY ? ' gros (-10%)' : ''} ${qty} × ${catCode}`);
        $('sale-qty').value = 1;
        updateSalePreview();
        return;
      }

      const { data, error } = await state.supabase.rpc('record_sale_fifo', params);
      if (error) {
        if ((error.message || '').toLowerCase().includes('fetch')) {
          enqueueOfflineOperation('record_sale_fifo', params, `Vente${qty >= WHOLESALE_MIN_QTY ? ' gros (-10%)' : ''} ${qty} × ${catCode}`);
          return;
        }
        throw error;
      }

      const sale = data?.sale;
      const grosTag = Number(sale?.discount_percent || 0) > 0 ? ` gros (−${Math.round(Number(sale.discount_percent))}%)` : '';
      showToast(`Vente${grosTag} validée : ${fmtFCFA(sale?.total_amount)} (Bénéfice +${fmtFCFA(sale?.realized_profit)})`, 'success');
      $('sale-qty').value = 1;
      await fetchAllData();
      renderAll();
    } catch (err) {
      showToast(err.message || 'Erreur lors de la vente', 'error');
    } finally {
      btn.textContent = 'CONFIRMER LA VENTE';
      updateSalePreview();
    }
  });

  $('stock-filter-cat').addEventListener('change', renderStockView);

  ['pur-category', 'pur-qty', 'pur-unit-price', 'pur-shipping', 'pur-other'].forEach((id) => {
    $(id).addEventListener('input', updatePurchasePreview);
    $(id).addEventListener('change', updatePurchasePreview);
  });

  $('purchase-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdmin()) return;

    const params = {
      p_purchase_date: $('pur-date').value,
      p_category_code: $('pur-category').value,
      p_model_name: $('pur-model').value.trim(),
      p_quantity: parseInt($('pur-qty').value, 10),
      p_unit_purchase_price: Number($('pur-unit-price').value),
      p_supplier: $('pur-supplier').value.trim() || null,
      p_shipping_cost: Number($('pur-shipping').value || 0),
      p_other_procurement_cost: Number($('pur-other').value || 0),
      p_client_tx_id: generateUUID()
    };

    const btn = $('btn-submit-purchase');
    btn.disabled = true;

    try {
      if (!navigator.onLine) {
        enqueueOfflineOperation('record_purchase_lot', params, `Achat ${params.p_quantity} × ${params.p_category_code}`);
        $('purchase-form').reset();
        $('pur-date').value = todayISO();
        updatePurchasePreview();
        return;
      }

      const { error } = await state.supabase.rpc('record_purchase_lot', params);
      if (error) throw error;

      showToast('Achat enregistré et stock mis à jour pour les 5 associés', 'success');
      $('purchase-form').reset();
      $('pur-date').value = todayISO();
      await fetchAllData();
      renderAll();
    } catch (err) {
      showToast(err.message || "Erreur lors de l'achat", 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('exp-scope').addEventListener('change', () => {
    $('exp-lot-wrap').classList.toggle('hidden', $('exp-scope').value !== 'PROCUREMENT_ALLOCATED');
  });

  $('expense-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdmin()) return;
    const scope = $('exp-scope').value;
    const lotId = scope === 'PROCUREMENT_ALLOCATED' ? ($('exp-lot').value || null) : null;
    if (scope === 'PROCUREMENT_ALLOCATED' && !lotId) {
      showToast('Aucun lot éligible disponible pour incorporer ce frais.', 'error');
      return;
    }

    const params = {
      p_expense_date: $('exp-date').value,
      p_expense_category: $('exp-category').value,
      p_expense_scope: scope,
      p_description: $('exp-desc').value.trim(),
      p_amount: Number($('exp-amount').value),
      p_purchase_lot_id: lotId,
      p_client_tx_id: generateUUID()
    };

    const btn = $('btn-submit-expense');
    btn.disabled = true;

    try {
      if (!navigator.onLine) {
        enqueueOfflineOperation('record_expense', params, `Dépense ${fmtFCFA(params.p_amount)}`);
        $('expense-form').reset();
        $('exp-date').value = todayISO();
        return;
      }

      const { error } = await state.supabase.rpc('record_expense', params);
      if (error) throw error;

      showToast('Dépense enregistrée avec succès', 'success');
      $('expense-form').reset();
      $('exp-date').value = todayISO();
      $('exp-lot-wrap').classList.add('hidden');
      await fetchAllData();
      renderAll();
    } catch (err) {
      showToast(err.message || 'Erreur dépense', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('history-scope-filter').addEventListener('change', renderOperationsView);

  document.addEventListener('click', async (e) => {
    const cancelSaleBtn = e.target.closest('[data-cancel-sale]');
    if (cancelSaleBtn) {
      const id = cancelSaleBtn.dataset.cancelSale;
      openModal('Annuler la vente (traçabilité audit)', `
        <form id="modal-cancel-sale-form" class="stack-md">
          <p class="muted">Le stock sera restauré exactement sur les lots FIFO d'origine.</p>
          <div class="field">
            <label for="m-reason">Motif obligatoire</label>
            <input id="m-reason" type="text" required placeholder="Ex: Erreur de saisie quantité" />
          </div>
          <button type="submit" class="btn btn-danger btn-lg">Confirmer l'annulation</button>
        </form>
      `);
      $('modal-cancel-sale-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          const { error } = await state.supabase.rpc('cancel_sale', {
            p_sale_id: id,
            p_reason: $('m-reason').value.trim()
          });
          if (error) throw error;
          closeModal();
          showToast('Vente annulée et stock restauré', 'success');
          await fetchAllData();
          renderAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    const retSaleBtn = e.target.closest('[data-return-sale]');
    if (retSaleBtn) {
      const id = retSaleBtn.dataset.returnSale;
      const maxRet = parseInt(retSaleBtn.dataset.maxRet, 10);
      openModal('Enregistrer un retour client', `
        <form id="modal-return-form" class="stack-md">
          <div class="field">
            <label for="m-ret-qty">Quantité retournée (max ${maxRet})</label>
            <input id="m-ret-qty" type="number" min="1" max="${maxRet}" value="1" required />
          </div>
          <div class="field">
            <label for="m-ret-reason">Motif du retour</label>
            <input id="m-ret-reason" type="text" required placeholder="Ex: Changement de taille / retour boutique" />
          </div>
          <button type="submit" class="btn btn-warning btn-lg">Valider le retour au stock</button>
        </form>
      `);
      $('modal-return-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          const { error } = await state.supabase.rpc('record_stock_return', {
            p_sale_id: id,
            p_quantity: parseInt($('m-ret-qty').value, 10),
            p_reason: $('m-ret-reason').value.trim()
          });
          if (error) throw error;
          closeModal();
          showToast('Retour enregistré et stock réintégré', 'success');
          await fetchAllData();
          renderAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    const cancelLotBtn = e.target.closest('[data-cancel-lot]');
    if (cancelLotBtn) {
      const id = cancelLotBtn.dataset.cancelLot;
      openModal("Annuler le lot d'achat", `
        <form id="modal-cancel-lot-form" class="stack-md">
          <div class="field">
            <label for="m-lot-reason">Motif obligatoire</label>
            <input id="m-lot-reason" type="text" required placeholder="Ex: Erreur sur le bon fournisseur" />
          </div>
          <button type="submit" class="btn btn-danger btn-lg">Confirmer l'annulation du lot</button>
        </form>
      `);
      $('modal-cancel-lot-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          const { error } = await state.supabase.rpc('cancel_purchase_lot', {
            p_lot_id: id,
            p_reason: $('m-lot-reason').value.trim()
          });
          if (error) throw error;
          closeModal();
          showToast('Lot annulé avec traçabilité', 'success');
          await fetchAllData();
          renderAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    const cancelExpBtn = e.target.closest('[data-cancel-exp]');
    if (cancelExpBtn) {
      const id = cancelExpBtn.dataset.cancelExp;
      openModal('Annuler la dépense', `
        <form id="modal-cancel-exp-form" class="stack-md">
          <div class="field">
            <label for="m-exp-reason">Motif obligatoire</label>
            <input id="m-exp-reason" type="text" required placeholder="Ex: Dépense saisie en double" />
          </div>
          <button type="submit" class="btn btn-danger btn-lg">Confirmer l'annulation</button>
        </form>
      `);
      $('modal-cancel-exp-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          const { error } = await state.supabase.rpc('cancel_expense', {
            p_expense_id: id,
            p_reason: $('m-exp-reason').value.trim()
          });
          if (error) throw error;
          closeModal();
          showToast('Dépense annulée', 'success');
          await fetchAllData();
          renderAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    const savePriceBtn = e.target.closest('[data-save-price]');
    if (savePriceBtn) {
      const code = savePriceBtn.dataset.savePrice;
      const newPrice = Number($(`price-input-${code}`).value);
      try {
        const { error } = await state.supabase.rpc('update_category_price', {
          p_category_code: code,
          p_new_price: newPrice,
          p_reason: 'Modification tarifaire administrateur'
        });
        if (error) throw error;
        showToast(`Prix ${code} mis à jour : ${fmtFCFA(newPrice)}`, 'success');
        await fetchAllData();
        renderAll();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return;
    }

    const editProfileBtn = e.target.closest('[data-edit-profile]');
    if (editProfileBtn) {
      const p = state.data.profiles.find((x) => x.id === editProfileBtn.dataset.editProfile);
      if (!p) return;
      openModal(`Gérer ${p.full_name}`, `
        <form id="modal-profile-form" class="stack-md">
          <div class="field">
            <label for="m-prof-name">Nom complet</label>
            <input id="m-prof-name" type="text" required value="${escapeHtml(p.full_name)}" />
          </div>
          <div class="field">
            <label for="m-prof-role">Rôle</label>
            <select id="m-prof-role">
              <option value="ADMIN" ${p.role === 'ADMIN' ? 'selected' : ''}>Administrateur</option>
              <option value="VENDEUR" ${p.role === 'VENDEUR' ? 'selected' : ''}>Vendeur associé</option>
            </select>
          </div>
          <div class="field">
            <label for="m-prof-active">Statut</label>
            <select id="m-prof-active">
              <option value="true" ${p.is_active ? 'selected' : ''}>Actif</option>
              <option value="false" ${!p.is_active ? 'selected' : ''}>Désactivé</option>
            </select>
          </div>
          <button type="submit" class="btn btn-primary btn-lg">Enregistrer</button>
        </form>
      `);
      $('modal-profile-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          const { error } = await state.supabase.rpc('admin_update_profile', {
            p_profile_id: p.id,
            p_full_name: $('m-prof-name').value.trim(),
            p_role: $('m-prof-role').value,
            p_is_active: $('m-prof-active').value === 'true'
          });
          if (error) throw error;
          closeModal();
          showToast('Compte associé mis à jour', 'success');
          await fetchAllData();
          renderAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      return;
    }

    const retryConflict = e.target.closest('[data-retry-conflict]');
    if (retryConflict) {
      const id = retryConflict.dataset.retryConflict;
      const conflicts = getConflicts();
      const target = conflicts.find((c) => c.id === id);
      if (target) {
        setConflicts(conflicts.filter((c) => c.id !== id));
        const q = getOfflineQueue();
        q.push({ id: target.id, createdAt: target.createdAt, rpcName: target.rpcName, params: target.params, label: target.label });
        setOfflineQueue(q);
        closeModal();
        await processOfflineQueue();
      }
      return;
    }

    const dropConflict = e.target.closest('[data-drop-conflict]');
    if (dropConflict) {
      const id = dropConflict.dataset.dropConflict;
      setConflicts(getConflicts().filter((c) => c.id !== id));
      openConflictsModal();
    }
  });

  $('btn-export-backup').addEventListener('click', () => {
    const backup = {
      exportedAt: new Date().toISOString(),
      exportedBy: state.profile?.email,
      version: '1.0',
      tables: state.data
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    triggerDownload(blob, `maillot_business_backup_${todayISO()}.json`);
    showToast('Sauvegarde JSON téléchargée', 'success');
  });

  $('report-type').addEventListener('change', renderReportsView);
  $('report-period').addEventListener('change', renderReportsView);
  $('btn-export-xlsx').addEventListener('click', exportReportExcel);
  $('btn-export-csv').addEventListener('click', exportReportCSV);
  $('btn-export-pdf').addEventListener('click', exportReportPDF);

  $('btn-close-modal').addEventListener('click', closeModal);
  $('modal-overlay').addEventListener('click', (e) => {
    if (e.target === $('modal-overlay')) closeModal();
  });
}

document.addEventListener('DOMContentLoaded', boot);
