import mongoose, { type Document, type Model, Schema } from 'mongoose';

/**
 * Server-side blocklist of refresh tokens invalidated by logout (auth-004).
 *
 * Refresh tokens are otherwise stateless JWTs, so revoking one means recording
 * it here and having the refresh endpoint reject any token whose hash is
 * present. Only a SHA-256 hash of the token is stored — never the bearer
 * credential itself — so a leaked database dump does not expose usable tokens.
 *
 * `expiresAt` carries a TTL index (`expires: 0`): MongoDB automatically purges
 * each entry once the token would have expired on its own, keeping the
 * blocklist bounded to the active 7-day refresh window.
 */
export interface RevokedTokenAttributes {
  /** SHA-256 hex digest of the revoked refresh token. */
  tokenHash: string;
  /** When the token's own `exp` lapses — the row self-deletes at this time. */
  expiresAt: Date;
}

export interface RevokedTokenDocument extends RevokedTokenAttributes, Document {
  createdAt: Date;
}

const revokedTokenSchema = new Schema<RevokedTokenDocument>(
  {
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const RevokedToken: Model<RevokedTokenDocument> =
  (mongoose.models.RevokedToken as Model<RevokedTokenDocument>) ??
  mongoose.model<RevokedTokenDocument>('RevokedToken', revokedTokenSchema);
