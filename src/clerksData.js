// People & Roles Data Model & Catalog for Settings Screen
// Matches LottoTrack Reference UI Specification

export const REFERENCE_SETTINGS_PEOPLE = [
  {
    id: 'clk_admin',
    name: 'Admin',
    signInName: 'admin',
    role: 'Owner / Admin',
    roleDesc: 'Everything: rules, people, corrections, backups, all reports',
    pin: '1234'
  },
  {
    id: 'clk_master',
    name: 'master',
    signInName: 'master',
    role: 'Owner',
    roleDesc: 'Owner · can change settings and clear data',
    pin: '1234'
  }
];

export const REFERENCE_SETTINGS_ROLES_PEOPLE = [
  {
    id: 'clk_admin',
    initial: 'A',
    name: 'Admin',
    signInName: 'admin',
    role: 'Owner / Admin',
    roleBadgeClass: 'badge-role-admin',
    canDo: 'Everything: rules, people, corrections, backups, all reports',
    stores: 'All stores',
    status: 'Active',
    statusClass: 'badge-status-active',
    pin: '1234'
  },
  {
    id: 'clk_master',
    initial: 'M',
    name: 'master',
    signInName: 'master',
    role: 'Owner',
    roleBadgeClass: 'badge-role-owner',
    canDo: 'Owner · can change settings and clear data',
    stores: 'All stores',
    status: 'Active',
    statusClass: 'badge-status-active',
    pin: '1234'
  }
];

export function getSettingsPeopleList(state) {
  if (state && Array.isArray(state.clerks) && state.clerks.length > 0) {
    return state.clerks;
  }
  return JSON.parse(JSON.stringify(REFERENCE_SETTINGS_PEOPLE));
}

export function getSettingsRolesPeopleList(state) {
  if (state && Array.isArray(state.rolesPeople) && state.rolesPeople.length > 0) {
    return state.rolesPeople;
  }
  return JSON.parse(JSON.stringify(REFERENCE_SETTINGS_ROLES_PEOPLE));
}

export const REFERENCE_MODERN_SETTINGS_PEOPLE = [
  {
    name: 'Amigo',
    signInName: 'amigo',
    role: 'Owner',
    roleBadgeClass: 'badge-role-owner',
    canDo: 'Owner · can change settings and clear data',
    active: true,
    pin: '1234',
    password: '1234',
    storeId: 'store_amigo',
    storeName: 'Amigo Food Mart'
  },
  {
    name: 'Admin',
    signInName: 'admin',
    role: 'Owner / Admin',
    roleBadgeClass: 'badge-role-admin',
    canDo: 'Everything: rules, people, corrections, backups, all reports',
    active: true,
    pin: '1234',
    password: '1234',
    storeId: 'store_admin',
    storeName: 'ADMIN STORE'
  },
  {
    name: 'master',
    signInName: 'master',
    role: 'Owner',
    roleBadgeClass: 'badge-role-owner',
    canDo: 'Owner · can change settings and clear data',
    active: true,
    pin: '1234',
    password: '1234',
    storeId: 'store_amigo',
    storeName: 'Amigo Food Mart'
  }
];

const REGISTERED_USERS_KEY = 'lotto_registered_users_db';

function getStoreUsersStorageKey(storeId = null) {
  if (!storeId) return REGISTERED_USERS_KEY;
  const cleanId = String(storeId).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${REGISTERED_USERS_KEY}_${cleanId}`;
}

export function getRegisteredUsers(storeId = null) {
  const removedDefaults = new Set(['maulik', 'rosa', 'daniel', 'carlos', 'priya', 'kevin', 'dana', 'luis']);
  const scopedKey = getStoreUsersStorageKey(storeId);
  try {
    const raw = localStorage.getItem(scopedKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        let changed = false;
        const cleaned = parsed.filter(u => {
          const sName = (u?.signInName || '').toLowerCase();
          if (removedDefaults.has(sName)) return false;
          if (storeId && isPlatformAdmin(u)) return false;
          return !storeId || !u.storeId || u.storeId === storeId;
        });
        cleaned.forEach(u => {
          const sName = (u.signInName || '').toLowerCase();
          const isAmigo = sName === 'amigo' || sName === 'admin' || sName === 'master';
          if (storeId) {
            if (!u.storeId) {
              u.storeId = storeId;
              changed = true;
            }
          } else if (!isAmigo && (!u.storeId || u.storeId === 'store_amigo')) {
            const cleanId = sName.replace(/[^a-z0-9_]/g, '_');
            u.storeId = `store_${cleanId}`;
            u.storeName = `${u.name || cleanId.toUpperCase()} Store`;
            changed = true;
          }
        });
        if (changed) {
          saveRegisteredUsers(cleaned, storeId);
        }
        if (cleaned.length > 0 || storeId) {
          return cleaned;
        }
      }
    }
    if (storeId) {
      // Partitioned lazy seed for this store only (never pull platform admins or another store's staff)
      const legacyRaw = localStorage.getItem(REGISTERED_USERS_KEY);
      const sourceList = legacyRaw ? JSON.parse(legacyRaw) : REFERENCE_MODERN_SETTINGS_PEOPLE;
      const scopedSeed = Array.isArray(sourceList)
        ? sourceList.filter(u => u && !isPlatformAdmin(u) && !removedDefaults.has((u.signInName || '').toLowerCase()) && (u.storeId === storeId || (!u.storeId && storeId === 'store_amigo')))
            .map(u => ({ ...u, storeId }))
        : [];
      saveRegisteredUsers(scopedSeed, storeId);
      return scopedSeed;
    }
  } catch (e) {
    console.warn('Error reading registered users DB:', e);
  }
  const initial = JSON.parse(JSON.stringify(REFERENCE_MODERN_SETTINGS_PEOPLE));
  saveRegisteredUsers(initial, storeId);
  return initial;
}

export function saveRegisteredUsers(users, storeId = null) {
  try {
    const cleanUsers = Array.isArray(users)
      ? (storeId
          ? users.filter(u => u && !isPlatformAdmin(u) && (!u.storeId || u.storeId === storeId)).map(u => ({ ...u, storeId }))
          : users)
      : [];
    localStorage.setItem(getStoreUsersStorageKey(storeId), JSON.stringify(cleanUsers));
  } catch (e) {
    console.error('Failed to save registered users DB:', e);
  }
}

export function isPlatformAdmin(user) {
  if (!user) return false;
  const username = (user.signInName || user.username || '').toLowerCase();
  const role = String(user.role || '').toUpperCase();
  return username === 'admin' || role === 'SUPER_ADMIN' || user.isAdmin === true;
}

export function registerNewUser(username, password) {
  const normUser = String(username || '').trim().toLowerCase();
  const normPass = String(password || '').trim();
  if (!normUser || !normPass) return null;

  // Never allow registering as admin through store registration (Security Requirement 6)
  if (normUser === 'admin' || normUser === 'superadmin' || normUser === 'root') {
    return null;
  }

  const users = getRegisteredUsers();
  const existing = users.find(u => u.signInName?.toLowerCase() === normUser);
  if (existing) return existing;

  const cleanId = normUser.replace(/[^a-z0-9_]/g, '_');
  const displayName = username.trim().charAt(0).toUpperCase() + username.trim().slice(1);
  const isAmigo = normUser === 'amigo' || normUser === 'master';
  const storeId = isAmigo ? 'store_amigo' : `store_${cleanId}`;
  const storeName = isAmigo ? 'Amigo Food Mart' : `${displayName} Store`;

  const newUser = {
    id: `usr_${Date.now()}_${cleanId}`,
    name: displayName,
    signInName: normUser,
    password: normPass,
    pin: normPass,
    role: isAmigo ? 'Owner' : 'Store Owner',
    roleBadgeClass: isAmigo ? 'badge-role-owner' : 'badge-role-cashier',
    canDo: 'Rules, people, inventory, shifts, and ticket requests',
    isAdmin: false,
    active: true,
    storeId: storeId,
    storeName: storeName,
    createdAt: new Date().toISOString(),
    lastLoginAt: new Date().toISOString()
  };

  users.push(newUser);
  saveRegisteredUsers(users);

  // Sync new store into lotto_stores_list
  if (!isAmigo) {
    try {
      const rawStores = localStorage.getItem('lotto_stores_list');
      let stores = rawStores ? JSON.parse(rawStores) : [];
      if (!Array.isArray(stores) || stores.length === 0) {
        stores = [
          { id: 'store_amigo', name: 'AMIGO FOOD MART', address: '2300 MOODY RD WARNER ROBINS, GA, 31088', retailerNumber: 'GA-89412', phone: '(478) 923-4567', totalBoxes: 65, status: 'ACTIVE' },
          { id: 'store_downtown', name: 'DOWNTOWN QUICK MART', address: '104 N COMMERCIAL BLVD, WARNER ROBINS, GA, 31088', retailerNumber: 'GA-94103', phone: '(478) 953-8821', totalBoxes: 60, status: 'ACTIVE' }
        ];
      }
      if (!stores.some(s => s.id === storeId)) {
        stores.push({
          id: storeId,
          name: storeName.toUpperCase(),
          address: `${displayName} Location`,
          retailerNumber: `GA-${Math.floor(10000 + Math.random() * 90000)}`,
          phone: '(555) 000-0000',
          totalBoxes: 65,
          status: 'ACTIVE'
        });
        localStorage.setItem('lotto_stores_list', JSON.stringify(stores));
      }
    } catch (e) {
      console.error('Failed to sync store to stores list:', e);
    }
  }

  return newUser;
}

export function authenticateOrRegisterUser(username, password, state) {
  if (!username) return { success: false, reason: 'USER_EMPTY', message: 'Please enter your sign-in name.' };
  if (!password) return { success: false, reason: 'PASS_EMPTY', message: 'Please enter your password or PIN.' };

  const normUser = String(username).trim().toLowerCase();
  const normPass = String(password).trim();

  // 1. Check Platform Administrator Account
  if (normUser === 'admin' || normUser === 'superadmin' || normUser === 'admin@jackpotlo.com') {
    const users = getRegisteredUsers();
    const adminUser = users.find(u => u.signInName?.toLowerCase() === normUser) || {
      id: 'usr_admin',
      name: 'System Administrator',
      signInName: 'admin',
      role: 'SUPER_ADMIN',
      isAdmin: true,
      storeId: 'store_admin',
      storeName: 'ADMIN STORE',
      pin: '1234',
      password: '1234'
    };

    const isPassValid = (adminUser.password && adminUser.password === normPass) ||
                        (adminUser.pin && adminUser.pin === normPass);

    if (isPassValid) {
      adminUser.isAdmin = true;
      adminUser.role = 'SUPER_ADMIN';
      adminUser.lastLoginAt = new Date().toISOString();
      return {
        success: true,
        isNew: false,
        isAdmin: true,
        redirect: '/admin',
        user: adminUser
      };
    } else {
      return {
        success: false,
        reason: 'INVALID_PASSWORD',
        message: 'Incorrect password for Platform Administrator.'
      };
    }
  }

  const users = getRegisteredUsers();
  const matched = users.find(u => 
    u.signInName?.toLowerCase() === normUser || 
    u.name?.toLowerCase() === normUser
  );

  // User does not exist: REJECT! Only approved accounts can log in!
  if (!matched) {
    return {
      success: false,
      reason: 'USER_NOT_FOUND',
      message: 'Account not found. Only approved user accounts can sign in.'
    };
  }

  if (matched.accountStatus && matched.accountStatus !== 'APPROVED') {
    return {
      success: false,
      reason: 'NOT_APPROVED',
      message: 'Access Denied: Account is pending administrator approval. Only approved accounts can log in.'
    };
  }

  // If user exists: verify password or PIN
  let isValid = false;
  if (matched.password) {
    isValid = (String(matched.password).trim() === normPass) || (matched.pin && String(matched.pin).trim() === normPass);
  } else if (matched.pin) {
    isValid = String(matched.pin).trim() === normPass;
  }

  if (isValid) {
    matched.lastLoginAt = new Date().toISOString();
    matched.isAdmin = false;
    saveRegisteredUsers(users);
    return {
      success: true,
      isNew: false,
      isAdmin: false,
      redirect: '/',
      user: matched
    };
  }

  return {
    success: false,
    reason: 'INVALID_PASSWORD',
    message: `Incorrect password for "${username}". Please check your password and try again.`
  };
}

export function getAllAuthUsers(state) {
  const map = new Map();
  const targetStoreId = state?.storeId || null;
  // 1. Registered users database (scoped to current store when present)
  const registered = getRegisteredUsers(targetStoreId);
  registered.forEach(u => {
    if (u && u.signInName && (!targetStoreId || !u.storeId || u.storeId === targetStoreId)) {
      map.set(u.signInName.toLowerCase(), { ...u });
    }
  });

  // 2. Base modern settings people fallback (store-scoped, preserving admin separation)
  REFERENCE_MODERN_SETTINGS_PEOPLE.forEach(u => {
    const uKey = u.signInName.toLowerCase();
    if (targetStoreId && isPlatformAdmin(u) && targetStoreId !== 'store_admin') return;
    if (targetStoreId && u.storeId && u.storeId !== targetStoreId) return;
    if (!map.has(uKey)) {
      map.set(uKey, { ...u });
    }
  });

  // 3. Overlay from state.settingsPeopleList if customized
  if (state && Array.isArray(state.settingsPeopleList)) {
    state.settingsPeopleList.forEach(u => {
      if (u.signInName) {
        const key = u.signInName.toLowerCase();
        const existing = map.get(key) || {};
        const isAdminKey = key === 'admin';
        const isAmigo = key === 'amigo' || key === 'master';
        const cleanId = key.replace(/[^a-z0-9_]/g, '_');
        const storeId = isAdminKey ? 'store_admin' : (u.storeId || existing.storeId || (isAmigo ? 'store_amigo' : `store_${cleanId}`));
        const storeName = isAdminKey ? 'ADMIN STORE' : (u.storeName || existing.storeName || (isAmigo ? 'Amigo Food Mart' : `${key.toUpperCase()} Store`));
        const pin = u.pin || existing.pin || '1234';
        map.set(key, { ...existing, ...u, storeId, storeName, pin });
      }
    });
  }

  // 4. Overlay from state.clerks or rolesPeople if present
  if (state && Array.isArray(state.clerks)) {
    state.clerks.forEach(c => {
      const key = (c.name || '').toLowerCase();
      if (key && !map.has(key)) {
        map.set(key, {
          name: c.name,
          signInName: key,
          role: c.role || 'Cashier',
          roleBadgeClass: 'badge-role-cashier',
          pin: c.pin || '1234',
          storeId: 'store_amigo',
          storeName: 'Amigo Food Mart',
          active: true
        });
      }
    });
  }

  return Array.from(map.values());
}

export function findUserByCredentials(username, password, state) {
  return authenticateOrRegisterUser(username, password, state);
}

export function lookupUserAssignedStore(username, state) {
  if (!username) return null;
  const normUser = String(username).trim().toLowerCase();
  if (normUser === 'admin' || normUser === 'adm_001' || normUser === 'admin@jackpotlo.com') {
    return {
      storeId: 'store_admin',
      storeName: 'ADMIN STORE',
      user: { name: 'Platform Administrator', signInName: 'admin', role: 'SUPER_ADMIN', isAdmin: true }
    };
  }
  const isAmigo = normUser === 'amigo' || normUser === 'master' || normUser === 'amigofoodmart2300@gmail.com';
  if (isAmigo) {
    return {
      storeId: 'store_amigo',
      storeName: 'Amigo Food Mart',
      user: { name: 'Amigo', signInName: normUser }
    };
  }
  const users = getAllAuthUsers(state);
  const matched = users.find(u => 
    u.signInName?.toLowerCase() === normUser || 
    u.name?.toLowerCase() === normUser
  );
  if (matched) {
    const cleanId = normUser.replace(/[^a-z0-9_]/g, '_');
    const storeId = matched.storeId || `store_${cleanId}`;
    const storeName = matched.storeName || `${matched.name || cleanId.toUpperCase()} Store`;
    return {
      storeId,
      storeName,
      user: matched
    };
  }
  const cleanId = normUser.replace(/[^a-z0-9_]/g, '_');
  const disp = username.trim().charAt(0).toUpperCase() + username.trim().slice(1);
  return {
    storeId: `store_${cleanId}`,
    storeName: `${disp} Store`,
    user: null
  };
}

export function isCurrentAdmin(state) {
  // All functionality is usable by anyone in this store system
  return true;
}

export function verifyAdminCredentials(pinOrPassword, state) {
  return true;
}


