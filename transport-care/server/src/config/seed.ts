import bcrypt from 'bcrypt';
import { User } from '../models/user';
import { env } from './env';

/** Cost factor for bcrypt password hashing (hard constraint: 12 rounds). */
const BCRYPT_ROUNDS = 12;

/**
 * Ensures a super_admin account exists. On the very first startup (empty users
 * collection / no super_admin) it creates one from SUPER_ADMIN_USERNAME and
 * SUPER_ADMIN_PASSWORD, hashing the password with bcrypt. On every subsequent
 * startup the existing account is detected and no duplicate is created.
 *
 * Runs as part of server startup rather than as a standalone script.
 */
export async function seedSuperAdmin(): Promise<void> {
  const existing = await User.exists({ role: 'super_admin' });
  if (existing) {
    return;
  }

  const username = env.superAdminUsername;
  const password = env.superAdminPassword;
  if (!username || !password) {
    console.error(
      'Cannot seed super admin: SUPER_ADMIN_USERNAME and SUPER_ADMIN_PASSWORD must be set.',
    );
    return;
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  await User.create({
    username,
    passwordHash,
    role: 'super_admin',
    name: 'Super Admin',
    status: 'active',
  });

  console.log(`Super admin created: ${username}`);
}
