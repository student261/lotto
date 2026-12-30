// Hands a successful login / purchase response to the POS app (/app), which restores
// its session from these storage keys on boot (see src/main.js finalizeAuthLoginSuccess).
export function enterPos(data, fallbackEmail = '') {
  const user = data.user || {};
  const isAdmin = Boolean(data.isAdmin || data.mode === 'ADMIN' || user.role === 'SUPER_ADMIN');
  const token = data.token || '';
  const statuses = data.statuses || {};
  const storeId = data.storeId || user.storeId || (isAdmin ? 'store_admin' : '');
  const storeName = data.storeName || user.storeName || '';
  const onKey = isAdmin ? 'lotto_admin_token' : 'lotto_store_token';
  const offKey = isAdmin ? 'lotto_store_token' : 'lotto_admin_token';

  const session = JSON.stringify({
    name: user.name || storeName || (isAdmin ? 'Platform Administrator' : 'Store User'),
    username: user.username || fallbackEmail,
    signInName: user.username || fallbackEmail,
    email: user.email || fallbackEmail,
    storeId,
    retailerNumber: data.retailerNumber || user.retailerNumber || '',
    activeView: isAdmin ? 'admin' : 'pos',
    isAdmin,
    isStoreOwner: Boolean(user.isStoreOwner || String(user.role || '').trim().toUpperCase() === 'OWNER'),
    role: user.role || (isAdmin ? 'SUPER_ADMIN' : 'Owner'),
    adminToken: isAdmin ? token : '',
    storeToken: isAdmin ? '' : token,
    lotteryJurisdiction: data.lotteryJurisdiction ?? user.lotteryJurisdiction ?? null,
    lotteryState: data.lotteryState ?? user.lotteryState ?? null,
    lotteryFormat: data.lotteryFormat || null,
    jurisdictionConfigured: data.jurisdictionConfigured !== false,
    jurisdictionError: data.jurisdictionError || null,
    ...statuses,
    loginAt: new Date().toISOString()
  });

  for (const store of [localStorage, sessionStorage]) {
    store.removeItem(offKey);
    store.removeItem('lotto_signed_out');
    if (token) store.setItem(onKey, token);
    store.setItem('lotto_session_user', session);
  }
  if (!isAdmin) localStorage.setItem('lotto_remembered_user', user.email || fallbackEmail);

  if (!isAdmin && storeId) {
    localStorage.setItem('lotto_current_store_id', storeId);
    try {
      const parsedList = JSON.parse(localStorage.getItem('lotto_stores_list') || '[]');
      const list = Array.isArray(parsedList) ? parsedList : [];
      const cappedBoxes = Math.min(100, Math.max(1, Number(data.totalBoxes || user.totalBoxes || 65) || 65));
      const storeEntry = {
        id: storeId,
        storeId,
        name: storeName || storeId,
        address: data.storeAddress || user.storeAddress || '',
        retailerNumber: data.retailerNumber || user.retailerNumber || '',
        ownerUsername: user.ownerUsername || user.username || '',
        lotteryJurisdiction: data.lotteryJurisdiction ?? user.lotteryJurisdiction ?? null,
        lotteryState: data.lotteryState ?? user.lotteryState ?? null,
        totalBoxes: cappedBoxes,
        status: 'ACTIVE'
      };
      const idx = list.findIndex(s => s && (s.id === storeId || s.storeId === storeId));
      if (idx >= 0) {
        list[idx] = { ...list[idx], ...storeEntry, name: storeEntry.name || list[idx].name };
      } else {
        list.push(storeEntry);
      }
      localStorage.setItem('lotto_stores_list', JSON.stringify(list));
    } catch (_) { /* POS rebuilds its store list from the server */ }
  }

  window.location.assign(isAdmin ? '/app/#admin' : '/app/');
}

export async function postJson(url, body) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok && data.success !== false, status: resp.status, data };
}
