import React, { createContext, useContext, useEffect, useState, useMemo, useRef } from 'react';
import { db, DatabaseState } from '../db/storage';
import { AuthService, INACTIVITY_TIMEOUT_MS } from '../services/authService';
import { SyncService, SyncState } from '../services/syncService';
import { CloudflareApi } from '../services/cloudflareApi';
import { DebtService } from '../services/debtService';
import { loadAutoNotifySettings, runAutoNotifyCheck } from '../services/debtAutoNotify';
import { getSmsQuotaState, syncSmsQuotaFromServer } from '../services/smsQuotaService';
import { User, Sale, ToastMessage, Shop } from '../types';
import { getColorOption } from '../utils/colors';
import { generateUUID } from '../utils/crypto';

interface AppContextType {
  currentUser: User | null;
  dbState: DatabaseState;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  login: (user: User) => void;
  logout: () => void;
  refreshUser: () => void;
  // Shop context
  selectedShopId: string;
  setSelectedShopId: (shopId: string) => void;
  currentShop: Shop | null;
  availableShops: Shop[];
  // Toast notifications
  toasts: ToastMessage[];
  addToast: (toast: Omit<ToastMessage, 'id'>) => void;
  removeToast: (id: string) => void;
  // Receipt modal
  activeReceipt: Sale | null;
  showReceipt: (sale: Sale) => void;
  closeReceipt: () => void;
  // Sync status
  syncStatus: { state: SyncState; pendingCount: number };
  triggerSync: () => Promise<void>;
  // Settings
  updateSettings: (settings: any) => void;
  // Seller color theme
  sellerColor: ReturnType<typeof getColorOption>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    // Enforce 1-hour inactivity timeout on app startup / wake
    if (AuthService.isSessionExpired(INACTIVITY_TIMEOUT_MS)) {
      AuthService.logout({
        clearRemember: true,
        reason: 'Automatic sign-out after 1 hour of inactivity',
      });
      return null;
    }

    // Check active session first
    const active = AuthService.getActiveUser();
    if (active) {
      AuthService.touchActivity();
      return active;
    }

    // Check remembered user
    const remembered = AuthService.getRememberedUser();
    if (remembered) {
      AuthService.touchActivity();
      return remembered;
    }

    return null;
  });
  const [dbState, setDbState] = useState<DatabaseState>(() => db.getState());
  const [activeTab, setActiveTab] = useState<string>('dashboard');
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [activeReceipt, setActiveReceipt] = useState<Sale | null>(null);
  const [syncStatus, setSyncStatus] = useState(SyncService.getSyncStatus());
  const [selectedShopId, setSelectedShopIdState] = useState<string>(() => {
    const saved = localStorage.getItem('diocres_selected_shop_id');
    return saved || 'ALL';
  });

  const isSyncingRef = useRef<boolean>(false);
  const isPushingRef = useRef<boolean>(false);
  const lastPullTimeRef = useRef<number>(Date.now());
  const PULL_INTERVAL = 900000; // 15 minutes between pulls (D1 cost optimization)

  const setSelectedShopId = (shopId: string) => {
    setSelectedShopIdState(shopId);
    localStorage.setItem('diocres_selected_shop_id', shopId);
  };

  // Available shops based on current user
  const availableShops = useMemo(() => {
    const allShops = dbState.shops || [];
    if (!currentUser) return allShops;

    if (currentUser.role === 'ADMIN') {
      return allShops;
    }

    const assigned = currentUser.assignedShopIds || [];
    return allShops.filter(s => s.status === 'ACTIVE' && assigned.includes(s.id));
  }, [dbState.shops, currentUser]);

  // Current Shop entity
  const currentShop = useMemo(() => {
    if (selectedShopId === 'ALL') return null;
    return (dbState.shops || []).find(s => s.id === selectedShopId) || null;
  }, [dbState.shops, selectedShopId]);

  /**
   * PUSH PENDING ITEMS TO CLOUD
   * Called immediately after any local data change (via db.subscribe)
   */
  const pushPendingItems = async () => {
    if (isPushingRef.current || isSyncingRef.current) return;

    const queue = db.getSyncQueue();
    const pendingItems = queue.filter(item => item.status === 'PENDING');

    if (pendingItems.length === 0) return;

    isPushingRef.current = true;
    isSyncingRef.current = true;

    try {
      const online = await CloudflareApi.checkConnection();

      if (online) {
        console.log(`[Sync] Pushing ${pendingItems.length} items to cloud...`);

        const operations = pendingItems.map(item => ({
          id: item.id,
          operation: item.operation || item.action,
          entityType: item.entityType,
          entityId: item.entityId,
          payload: item.payload,
        }));

        const pushResult = await CloudflareApi.pushSync(operations);

        if (pushResult.success) {
          const updatedQueue = queue.map(item => {
            if (item.status === 'PENDING') {
              return { ...item, status: 'SYNCED' as const };
            }
            return item;
          });
          db.saveSyncQueue(updatedQueue);

          localStorage.setItem('omnibiz_last_synced_at', new Date().toISOString());

          const state = db.getState();
          setDbState({ ...state });
          setSyncStatus(SyncService.getSyncStatus());

          console.log(`[Sync] Successfully pushed ${pendingItems.length} items`);
        } else {
          console.log('[Sync] Push failed:', pushResult);
        }
      } else {
        console.log('[Sync] Offline - will retry later');
      }
    } catch (error) {
      console.log('[Sync] Push error:', error);
    } finally {
      isPushingRef.current = false;
      isSyncingRef.current = false;
    }
  };

  /**
   * PULL LATEST CLOUD DATA
   * Pulls every 15 minutes or on first load
   */
  const pullCloudData = async (force: boolean = false) => {
    if (isSyncingRef.current) return;

    const now = Date.now();
    const timeSinceLastPull = now - lastPullTimeRef.current;

    if (!force && timeSinceLastPull < PULL_INTERVAL) return;

    isSyncingRef.current = true;

    try {
      const online = await CloudflareApi.checkConnection();
      if (!online) {
        isSyncingRef.current = false;
        return;
      }

      console.log('[Sync] Pulling cloud data...');

      // Pass no since parameter to get ALL data on first load
      const pullResult = await CloudflareApi.pullSync();

      if (pullResult.success && pullResult.data) {
        SyncService.applyCloudData(pullResult.data);

        localStorage.setItem('omnibiz_last_synced_at', new Date().toISOString());
        localStorage.setItem('omnibiz_has_synced', 'true');

        const state = db.getState();
        setDbState({ ...state });
        setSyncStatus(SyncService.getSyncStatus());

        console.log('[Sync] Pull completed');
      }

      lastPullTimeRef.current = Date.now();
    } catch (error) {
      console.log('[Sync] Pull error:', error);
    } finally {
      isSyncingRef.current = false;
    }
  };

  // 1. FORCE FULL PULL ON FIRST LOAD (for incognito/new devices)
  useEffect(() => {
    const hasSynced = localStorage.getItem('omnibiz_has_synced');

    if (!hasSynced) {
      console.log('[FirstLoad] No previous sync - pulling all data from D1...');
      pullCloudData(true);
    } else {
      console.log('[FirstLoad] Has synced before - loading from local storage');
    }
  }, []);

  // 2. Listen to LocalDB changes and push immediately
  useEffect(() => {
    const unsubscribe = db.subscribe(() => {
      const state = db.getState();
      setDbState({ ...state });
      setSyncStatus(SyncService.getSyncStatus());

      if (currentUser) {
        const freshUser = state.users.find(u => u.id === currentUser.id);
        if (freshUser) {
          if (freshUser.status !== 'ACTIVE') {
            AuthService.logout();
            setCurrentUser(null);
            setToasts(prev => [...prev, {
              id: Date.now().toString(),
              type: 'warning',
              title: 'Account Deactivated',
              description: 'Your seller account has been deactivated by an Administrator.',
            }]);
          } else {
            setCurrentUser(freshUser);
            AuthService.setActiveUser(freshUser);
          }
        }
      }

      // PUSH: Immediately push pending items when db changes
      const pendingCount = db.getSyncQueue().filter(q => q.status === 'PENDING').length;
      if (pendingCount > 0) {
        pushPendingItems();
      }
    });

    return () => unsubscribe();
  }, [currentUser]);

  // 3. Pull cloud data every 15 minutes
  useEffect(() => {
    // Pull on login (if user logs in)
    if (currentUser) {
      pullCloudData(false);
      syncSmsQuotaFromServer();
    }

    // Pull every 15 minutes
    const interval = setInterval(() => {
      pullCloudData(false);
      syncSmsQuotaFromServer();
    }, PULL_INTERVAL);

    return () => clearInterval(interval);
  }, [currentUser]);

  // 3b. Background Debt Auto-Notify SMS check (respects 7:00 AM EAT & 9-10h anti-spam limits)
  useEffect(() => {
    if (!currentUser) return;

    const checkAutoNotify = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      if (getSmsQuotaState().remaining <= 0) return;
      const config = loadAutoNotifySettings();
      const allDebts = DebtService.getAllDebts(currentUser);
      const hasAnyCustomActive = allDebts.some(
        d =>
          !d.isFrozen &&
          d.type === 'WE_DEMAND' &&
          d.status !== 'PAID' &&
          d.autoNotifyFrequency !== undefined &&
          d.autoNotifyFrequency !== 'OFF'
      );
      if (config.frequency === 'OFF' && !hasAnyCustomActive) return;

      try {
        await runAutoNotifyCheck({
          currentUser,
          currencySymbol: db.getSettings().currencySymbol || 'TSh',
          settingsOverride: config,
        });
      } catch (err) {
        console.warn('[AutoNotify] Background check failed:', err);
      }
    };

    const initialTimer = setTimeout(checkAutoNotify, 8000);
    const interval = setInterval(checkAutoNotify, 15 * 60 * 1000);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(interval);
    };
  }, [currentUser?.id]);

  // 4. Push on reconnect
  useEffect(() => {
    const handleOnline = () => {
      console.log('[Sync] Connection restored - pushing pending items');
      pushPendingItems();
      // Pull on reconnect
      pullCloudData(true);
      syncSmsQuotaFromServer();
    };

    const handleOffline = () => {
      console.log('[Sync] Connection lost');
      setSyncStatus({ state: 'OFFLINE_LOCAL', pendingCount: SyncService.getPendingCount() });
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [currentUser]);

  // Ensure seller has a valid shop selected
  useEffect(() => {
    if (!currentUser) return;

    if (currentUser.role === 'SELLER') {
      const sellerShops = (dbState.shops || []).filter(
        s => s.status === 'ACTIVE' && (currentUser.assignedShopIds || []).includes(s.id)
      );

      if (sellerShops.length > 0) {
        const isCurrentValid = sellerShops.some(s => s.id === selectedShopId);
        if (!isCurrentValid || selectedShopId === 'ALL') {
          setSelectedShopId(sellerShops[0].id);
        }
      }
    }
  }, [currentUser, dbState.shops, selectedShopId]);

  const refreshUser = () => {
    const u = AuthService.getActiveUser();
    setCurrentUser(u);
  };

  const login = (user: User) => {
    // Get freshest user data from local DB (includes permissions)
    const allUsers = db.getUsers();
    const freshUser = allUsers.find(u => u.id === user.id) || user;

    console.log('[Login] User:', {
      id: freshUser.id,
      role: freshUser.role,
      permissions: freshUser.permissions,
    });

    AuthService.setActiveUser(freshUser);
    AuthService.touchActivity();
    setCurrentUser(freshUser);

    if (freshUser.role === 'ADMIN') {
      setActiveTab('dashboard');
    } else {
      setActiveTab('new_sale');
      const sellerShops = (dbState.shops || []).filter(
        s => s.status === 'ACTIVE' && (freshUser.assignedShopIds || []).includes(s.id)
      );
      if (sellerShops.length > 0) {
        setSelectedShopId(sellerShops[0].id);
      }
    }

    addToast({
      type: 'success',
      title: `Welcome back, ${freshUser.name}`,
      description: `Logged in as ${freshUser.role}`,
    });

    // Push any pending items and pull latest data (including updated permissions) after login
    setTimeout(() => {
      pushPendingItems();
      pullCloudData(true);
    }, 1000);
  };

  const logout = () => {
    // Push pending items before logout
    pushPendingItems();

    AuthService.logout();
    setCurrentUser(null);
    setActiveReceipt(null);
    setActiveTab('dashboard');
    addToast({
      type: 'info',
      title: 'Logged Out',
      description: 'Session ended securely.',
    });
  };

  // 5. Automatic sign-out after 1 hour of system inactivity
  useEffect(() => {
    if (!currentUser) return;

    let lastRecordedActivity = AuthService.getLastActivity() || Date.now();
    AuthService.touchActivity(lastRecordedActivity);
    let lastStorageWrite = Date.now();
    let hasSignedOut = false;

    const performAutoSignOut = () => {
      if (hasSignedOut) return;
      hasSignedOut = true;

      pushPendingItems();
      AuthService.logout({
        clearRemember: true,
        reason: 'Automatic sign-out after 1 hour of inactivity',
      });
      setCurrentUser(null);
      setActiveReceipt(null);
      setActiveTab('dashboard');
      setToasts(prev => [
        ...prev,
        {
          id: Date.now().toString() + Math.random().toString(36).substring(2, 6),
          type: 'warning',
          title: 'Session Timed Out',
          description: 'You were automatically signed out after 1 hour of inactivity.',
        },
      ]);
    };

    const checkInactivity = () => {
      const storedLast = AuthService.getLastActivity();
      const effectiveLast = Math.max(lastRecordedActivity, storedLast);
      if (Date.now() - effectiveLast >= INACTIVITY_TIMEOUT_MS) {
        performAutoSignOut();
      }
    };

    const handleUserActivity = () => {
      const now = Date.now();
      // If the device woke up after being idle >= 1 hour, sign out immediately instead of extending session
      const storedLast = AuthService.getLastActivity();
      const effectiveLast = Math.max(lastRecordedActivity, storedLast);
      if (now - effectiveLast >= INACTIVITY_TIMEOUT_MS) {
        performAutoSignOut();
        return;
      }

      lastRecordedActivity = now;
      // Throttle localStorage writes to once every 15 seconds
      if (now - lastStorageWrite >= 15000) {
        AuthService.touchActivity(now);
        lastStorageWrite = now;
      }
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        checkInactivity();
      }
    };

    const handleStorageSync = (e: StorageEvent) => {
      if (e.key === 'omnibiz_last_activity_at' && e.newValue) {
        const parsed = Number(e.newValue);
        if (Number.isFinite(parsed) && parsed > lastRecordedActivity) {
          lastRecordedActivity = parsed;
        }
      }
    };

    const activityEvents: (keyof WindowEventMap)[] = [
      'mousedown',
      'mousemove',
      'keydown',
      'touchstart',
      'pointerdown',
      'scroll',
      'click',
    ];

    activityEvents.forEach(evt =>
      window.addEventListener(evt, handleUserActivity, { passive: true })
    );
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('storage', handleStorageSync);

    const checkInterval = setInterval(checkInactivity, 30000);

    return () => {
      activityEvents.forEach(evt => window.removeEventListener(evt, handleUserActivity));
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('storage', handleStorageSync);
      clearInterval(checkInterval);
    };
  }, [currentUser]);

  const addToast = (toast: Omit<ToastMessage, 'id'>) => {
    const id = Date.now().toString() + Math.random().toString(36).substring(2, 6);
    setToasts(prev => [...prev, { ...toast, id }]);

    setTimeout(() => {
      removeToast(id);
    }, 4000);
  };

  const removeToast = (id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  };

  const showReceipt = (sale: Sale) => {
    setActiveReceipt(sale);
  };

  const closeReceipt = () => {
    setActiveReceipt(null);
  };

  const triggerSync = async () => {
    setSyncStatus({ state: 'SYNCING', pendingCount: syncStatus.pendingCount });

    // Push pending items
    await pushPendingItems();

    // Pull latest data (force)
    await pullCloudData(true);

    setSyncStatus(SyncService.getSyncStatus());

    const pendingCount = SyncService.getPendingCount();

    if (pendingCount === 0) {
      addToast({
        type: 'success',
        title: 'Synchronization Complete',
        description: 'All records up to date.',
      });
    } else {
      addToast({
        type: 'warning',
        title: 'Sync Status',
        description: `${pendingCount} items still pending. Will retry automatically.`,
      });
    }
  };

  const updateSettings = (newSettings: any) => {
    const currentSettings = db.getSettings();
    const updatedSettings = { ...currentSettings, ...newSettings };
    db.saveSettings(updatedSettings);

    db.enqueueSync({
      id: generateUUID(),
      operation: 'UPDATE_SETTINGS',
      entityType: 'SETTINGS',
      entityId: 'global',
      payload: updatedSettings,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
    });

    setDbState(db.getState());
    setSyncStatus(SyncService.getSyncStatus());

    // Push immediately
    pushPendingItems();
  };

  const sellerColor = useMemo(() => {
    return getColorOption(currentUser?.color || 'blue');
  }, [currentUser?.color]);

  return (
    <AppContext.Provider
      value={{
        currentUser,
        dbState,
        activeTab,
        setActiveTab,
        login,
        logout,
        refreshUser,
        selectedShopId,
        setSelectedShopId,
        currentShop,
        availableShops,
        toasts,
        addToast,
        removeToast,
        activeReceipt,
        showReceipt,
        closeReceipt,
        syncStatus,
        triggerSync,
        updateSettings,
        sellerColor,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
