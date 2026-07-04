import dotenv from 'dotenv';

// Load variables from a local .env file (if present) into process.env.
// In production the values are supplied by the host environment instead.
dotenv.config();

/**
 * Centralized, typed access to the server's environment configuration.
 * Values are read once at module load so the rest of the codebase never
 * touches `process.env` directly.
 */
export const env = {
  port: Number(process.env.PORT) || 3000,
  mongoUri: process.env.MONGODB_URI ?? '',
  jwtSecret: process.env.JWT_SECRET ?? '',
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET ?? '',
  superAdminUsername: process.env.SUPER_ADMIN_USERNAME ?? '',
  superAdminPassword: process.env.SUPER_ADMIN_PASSWORD ?? '',
} as const;
