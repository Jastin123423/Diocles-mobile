// src/services/authService.ts (UPDATED WITH REMEMBER ME & PERMISSIONS)
import { db } from '../db/storage';
import { User, UserRole, SellerPermissions } from '../types';
import { hashPassword, verifyPassword, generateUUID } from '../utils/crypto';
import { CloudflareApi } from './cloudflareApi';

const AUTH_STORAGE_KEY = 'omnibiz_active_session_v1';
const REMEMBER_KEY = 'omnibiz_remember_me';
const LAST_ACTIVITY_KEY = 'omnibiz_last_activity_at';
export const INACTIVITY_TIMEOUT_MS = 60 * 60 * 1000; // 1 hour

export class AuthService {
  public static touchActivity(timestamp: number = Date.now()): void {
    try {
      localStorage.setItem(LAST_ACTIVITY_KEY, String(timestamp));
    } catch {
      // Ignore storage quota errors
    }
  }

  public static getLastActivity(): number {
    try {
      const raw = localStorage.getItem(LAST_ACTIVITY_KEY);
      if (!raw) return 0;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : 0;
    } catch {
      return 0;
    }
  }

  public static clearLastActivity(): void {
    try {
      localStorage.removeItem(LAST_ACTIVITY_KEY);
    } catch {
      // Ignore
    }
  }

  public static isSessionExpired(timeoutMs: number = INACTIVITY_TIMEOUT_MS): boolean {
    const last = AuthService.getLastActivity();
    if (!last) return false;
    return Date.now() - last >= timeoutMs;
  }
  /**
   * Helper to parse permissions from various sources (string or object)
   */
  private static parsePermissions(permissions: any): SellerPermissions {
    if (!permissions) return {};
    try {
      if (typeof permissions === 'string') {
        return JSON.parse(permissions);
      }
      return permissions;
    } catch (e) {
      console.warn('Failed to parse permissions:', e);
      return {};
    }
  }

  public static async login(
    username: string,
    plainPassword: string,
    expectedRole?: UserRole
  ): Promise<{ success: boolean; user?: User; error?: string }> {
    const trimmedUsername = username.trim().toLowerCase();
    const users = db.getUsers();
    const user = users.find(u => u.username.toLowerCase() === trimmedUsername);

    if (!user) {
      // Try cloud login if local user not found
      try {
        const online = await CloudflareApi.checkConnection();
        if (online) {
          const cloudResult = await CloudflareApi.login(username, plainPassword);
          if (cloudResult.success && cloudResult.user) {
            // Parse permissions from cloud response
            const parsedPermissions = AuthService.parsePermissions(cloudResult.user.permissions);

            const cloudUser: User = {
              id: cloudResult.user.id,
              username: cloudResult.user.username,
              name: cloudResult.user.name,
              role: cloudResult.user.role,
              passwordHash: await hashPassword(plainPassword),
              color: cloudResult.user.color || 'blue',
              status: cloudResult.user.status || 'ACTIVE',
              assignedShopIds: cloudResult.user.assignedShopIds || [],
              avatarUrl: cloudResult.user.avatarUrl || cloudResult.user.avatar_url || null,
              permissions: parsedPermissions,
              createdAt: cloudResult.user.created_at || new Date().toISOString(),
              updatedAt: cloudResult.user.updated_at || new Date().toISOString(),
            };

            const updatedUsers = [...db.getUsers().filter(u => u.id !== cloudUser.id), cloudUser];
            db.saveUsers(updatedUsers);

            if (cloudResult.token) {
              CloudflareApi.setToken(cloudResult.token);
            }

            AuthService.setActiveUser(cloudUser);
            AuthService.touchActivity();

            db.addAuditLog({
              id: generateUUID(),
              userId: cloudUser.id,
              userName: cloudUser.name,
              action: 'USER_LOGIN',
              details: `${cloudUser.role} login successful via cloud (${cloudUser.username})`,
              entityType: 'AUTH',
              entityId: cloudUser.id,
              timestamp: new Date().toISOString(),
            });

            console.log('[Login] Cloud user:', {
              id: cloudUser.id,
              role: cloudUser.role,
              permissions: cloudUser.permissions,
            });

            return { success: true, user: cloudUser };
          }
        }
      } catch (error) {
        console.log('Cloud login failed, continuing offline:', error);
      }

      return { success: false, error: 'Account not found. Please check your username.' };
    }

    if (user.status !== 'ACTIVE') {
      return {
        success: false,
        error: 'This account is currently inactive. Please contact the administrator.',
      };
    }

    if (expectedRole && user.role !== expectedRole) {
      return {
        success: false,
        error: `Unauthorized role: This login portal is restricted to ${expectedRole.toLowerCase()} accounts.`,
      };
    }

    // Verify password hash
    const isValid = await verifyPassword(plainPassword, user.passwordHash);
    if (!isValid) {
      // Fallback check for admin 52775277 or seller default passwords
      if (plainPassword === '52775277' && user.role === 'ADMIN') {
        const newHash = await hashPassword('52775277');
        user.passwordHash = newHash;
        db.saveUsers(users);
      } else if (plainPassword === 'seller123' && user.role === 'SELLER') {
        const newHash = await hashPassword('seller123');
        user.passwordHash = newHash;
        db.saveUsers(users);
      } else {
        return { success: false, error: 'Incorrect password. Please try again.' };
      }
    }

    // Ensure permissions are parsed correctly from local user
    if (user.permissions && typeof user.permissions === 'string') {
      user.permissions = AuthService.parsePermissions(user.permissions);
      db.saveUsers(users);
    }

    // Persist session locally
    AuthService.setActiveUser(user);
    AuthService.touchActivity();

    // Audit log
    db.addAuditLog({
      id: generateUUID(),
      userId: user.id,
      userName: user.name,
      action: 'USER_LOGIN',
      details: `${user.role} login successful (${user.username})`,
      entityType: 'AUTH',
      entityId: user.id,
      timestamp: new Date().toISOString(),
    });

    console.log('[Login] Local user:', {
      id: user.id,
      name: user.name,
      role: user.role,
      permissions: user.permissions,
    });

    // Obtain cloud auth token (bounded wait so offline/slow connections never block login)
    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        const cloudLoginPromise = CloudflareApi.login(user.username, plainPassword);
        const timeoutPromise = new Promise<null>(resolve => setTimeout(() => resolve(null), 5000));
        const result = await Promise.race([cloudLoginPromise, timeoutPromise]);
        if (result && result.success && result.token) {
          CloudflareApi.setToken(result.token);
          console.log('Cloud token stored for future sync');
        } else if (result === null) {
          // Still capture token if slow request finishes shortly after
          cloudLoginPromise
            .then(lateResult => {
              if (lateResult?.success && lateResult.token) {
                CloudflareApi.setToken(lateResult.token);
              }
            })
            .catch(() => {
              /* ignore */
            });
        }
      } catch (err) {
        console.log('Cloud login deferred - will sync later:', err);
      }
    }

    return { success: true, user };
  }

  public static getActiveUser(): User | null {
    try {
      const stored = localStorage.getItem(AUTH_STORAGE_KEY);
      if (!stored) return null;
      const parsed = JSON.parse(stored) as User;
      // Refresh user from database to ensure up-to-date color/status/permissions
      const users = db.getUsers();
      const current = users.find(u => u.id === parsed.id);
      if (current && current.status === 'ACTIVE') {
        // Ensure permissions are parsed
        if (current.permissions && typeof current.permissions === 'string') {
          current.permissions = AuthService.parsePermissions(current.permissions);
        }
        return current;
      }
      return null;
    } catch {
      return null;
    }
  }

  public static setActiveUser(user: User | null): void {
    if (!user) {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    } else {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(user));
    }
  }

  // ==========================================
  // REMEMBER ME FUNCTIONS
  // ==========================================

  public static setRememberMe(user: User): void {
    localStorage.setItem(REMEMBER_KEY, JSON.stringify({ userId: user.id }));
  }

  public static clearRememberMe(): void {
    localStorage.removeItem(REMEMBER_KEY);
  }

  public static getRememberedUser(): User | null {
    try {
      const remembered = localStorage.getItem(REMEMBER_KEY);
      if (!remembered) return null;
      const { userId } = JSON.parse(remembered);
      const users = db.getUsers();
      const user = users.find(u => u.id === userId);
      if (user && user.status === 'ACTIVE') {
        // Ensure permissions are parsed
        if (user.permissions && typeof user.permissions === 'string') {
          user.permissions = AuthService.parsePermissions(user.permissions);
        }
        AuthService.setActiveUser(user);
        return user;
      }
      return null;
    } catch {
      return null;
    }
  }

  public static logout(options?: { clearRemember?: boolean; reason?: string }): void {
    const user = AuthService.getActiveUser();
    if (user) {
      db.addAuditLog({
        id: generateUUID(),
        userId: user.id,
        userName: user.name,
        action: 'USER_LOGOUT',
        details: options?.reason
          ? `User logged out (${user.username}) - ${options.reason}`
          : `User logged out (${user.username})`,
        entityType: 'AUTH',
        entityId: user.id,
        timestamp: new Date().toISOString(),
      });

      // Sync logout to cloud (non-blocking)
      CloudflareApi.logout(user.id).catch(() => {
        console.log('Cloud logout deferred');
      });
      CloudflareApi.clearToken();
    }
    AuthService.setActiveUser(null);
    AuthService.clearLastActivity();
    if (options?.clearRemember) {
      AuthService.clearRememberMe();
    }
  }

  public static async adminResetPassword(
    sellerId: string,
    newPass: string,
    currentUser: User
  ): Promise<{ success: boolean; error?: string }> {
    if (currentUser.role !== 'ADMIN' && !currentUser.permissions?.canManageSellers) {
      return {
        success: false,
        error: 'Permission denied: You do not have permission to reset seller passwords.',
      };
    }
    return AuthService.changePassword(sellerId, '', newPass, currentUser);
  }

  public static async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    callerUser: User
  ): Promise<{ success: boolean; error?: string }> {
    const canManageSellers =
      callerUser.role === 'ADMIN' || !!callerUser.permissions?.canManageSellers;

    // Sellers without canManageSellers can change only their own password.
    if (!canManageSellers && callerUser.id !== userId) {
      return {
        success: false,
        error: 'Permission denied: You cannot change another user password.',
      };
    }

    if (newPassword.length < 4) {
      return { success: false, error: 'New password must be at least 4 characters.' };
    }

    const users = db.getUsers();
    const targetUser = users.find(u => u.id === userId);
    if (!targetUser) {
      return { success: false, error: 'User not found.' };
    }

    // A seller with canManageSellers may only reset other SELLER accounts, never ADMIN accounts
    if (callerUser.role !== 'ADMIN' && callerUser.id !== userId && targetUser.role !== 'SELLER') {
      return {
        success: false,
        error: 'Permission denied: Only Administrator can change an Admin password.',
      };
    }

    // If seller is changing own password, verify old password first
    if (callerUser.id === userId && callerUser.role === 'SELLER') {
      const isValid = await verifyPassword(currentPassword, targetUser.passwordHash);
      if (!isValid) {
        return { success: false, error: 'Current password is not correct.' };
      }
    }

    const newHash = await hashPassword(newPassword);
    targetUser.passwordHash = newHash;
    targetUser.updatedAt = new Date().toISOString();

    db.saveUsers(users);

    db.addAuditLog({
      id: generateUUID(),
      userId: callerUser.id,
      userName: callerUser.name,
      action: 'PASSWORD_CHANGE',
      details: `Password changed for user ${targetUser.username} by ${callerUser.name}`,
      entityType: 'SELLER',
      entityId: targetUser.id,
      timestamp: new Date().toISOString(),
    });

    return { success: true };
  }

  // ==========================================
  // CHANGE ADMIN USERNAME
  // ==========================================
  public static changeAdminUsername(
    adminUserId: string,
    newUsername: string,
    currentUser: User
  ): { success: boolean; error?: string } {
    if (currentUser.role !== 'ADMIN') {
      return { success: false, error: 'Permission denied: Only Admin can change username.' };
    }

    if (!newUsername.trim() || newUsername.trim().length < 3) {
      return { success: false, error: 'Username must be at least 3 characters.' };
    }

    const cleanUsername = newUsername.trim().toLowerCase();
    const users = db.getUsers();

    // Check if username already taken
    if (users.some(u => u.username.toLowerCase() === cleanUsername && u.id !== adminUserId)) {
      return { success: false, error: `Username '${cleanUsername}' is already taken.` };
    }

    const targetUser = users.find(u => u.id === adminUserId);
    if (!targetUser) {
      return { success: false, error: 'Admin user not found.' };
    }

    targetUser.username = cleanUsername;
    targetUser.updatedAt = new Date().toISOString();
    db.saveUsers(users);

    // Update active session
    AuthService.setActiveUser(targetUser);

    // Sync to cloud - INCLUDE PERMISSIONS
    db.enqueueSync({
      id: generateUUID(),
      operation: 'UPDATE_SELLER',
      entityType: 'SELLER',
      entityId: targetUser.id,
      payload: {
        id: targetUser.id,
        username: targetUser.username,
        name: targetUser.name,
        role: targetUser.role,
        passwordHash: targetUser.passwordHash,
        color: targetUser.color,
        status: targetUser.status,
        assignedShopIds: targetUser.assignedShopIds,
        avatarUrl: targetUser.avatarUrl || null,
        permissions: targetUser.permissions || {},
        createdAt: targetUser.createdAt,
        updatedAt: targetUser.updatedAt,
      },
      status: 'PENDING',
      createdAt: new Date().toISOString(),
    });

    db.addAuditLog({
      id: generateUUID(),
      userId: currentUser.id,
      userName: currentUser.name,
      action: 'USERNAME_CHANGE',
      details: `Admin username changed to '${cleanUsername}'`,
      entityType: 'AUTH',
      entityId: targetUser.id,
      timestamp: new Date().toISOString(),
    });

    return { success: true };
  }
}
