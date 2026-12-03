import crypto from 'crypto';
import fs from 'fs';
import * as jose from 'jose';
import {
  VEYRA_JWT_ALGORITHM
} from './jwtContract.js';
import { query } from '../db.js';

export interface JwkPublicKey extends jose.JWK {
  kid: string;
  alg: string;
  use: string;
  kty: string;
  n: string;
  e: string;
}

export interface JwksResponse {
  keys: JwkPublicKey[];
}

export interface SigningKeyBundle {
  privateKey: any;
  publicKey: any;
  jwk: JwkPublicKey;
  kid: string;
}

/**
 * KeyManager
 *
 * Story VYR-020: RSA Key Pair Management & JWKS Publication
 *
 * Encapsulates:
 * - Loading RSA 2048+ private/public signing keys from environment (PEM or Base64) or file paths
 * - Autonomous ephemeral RSA keypair generation for development & test environments
 * - RFC 7517 JWKS generation for public key publication (GET /.well-known/jwks.json)
 * - Key rotation support: holds active signing key while preserving rotated public keys in JWKS
 */
class KeyManager {
  private activeBundle: SigningKeyBundle | null = null;
  private rotatedJwks: Map<string, JwkPublicKey> = new Map();
  private initPromise: Promise<SigningKeyBundle> | null = null;

  /**
   * Resets internal state. Intended for automated test isolation.
   */
  public reset(): void {
    this.activeBundle = null;
    this.rotatedJwks.clear();
    this.initPromise = null;
  }

  /**
   * Formats a raw PEM string by normalizing whitespace and line breaks.
   */
  private cleanPem(raw: string): string {
    let cleaned = raw.trim();
    if (!cleaned.includes('-----BEGIN') && /^[A-Za-z0-9+/=\s]+$/.test(cleaned)) {
      try {
        const decoded = Buffer.from(cleaned, 'base64').toString('utf8');
        if (decoded.includes('-----BEGIN')) {
          cleaned = decoded.trim();
        }
      } catch {
        // Fall back to original string
      }
    }
    // Handle escaped newlines from env strings (\n)
    return cleaned.replace(/\\n/g, '\n');
  }

  /**
   * Loads a PEM from an inline env variable or a file path.
   */
  private loadPemSource(envVal?: string, filePath?: string): string | null {
    if (envVal && envVal.trim()) {
      return this.cleanPem(envVal);
    }
    if (filePath && filePath.trim() && fs.existsSync(filePath.trim())) {
      try {
        return this.cleanPem(fs.readFileSync(filePath.trim(), 'utf8'));
      } catch (err) {
        console.error(`[KeyManager] Failed to read key file from ${filePath}:`, err);
      }
    }
    return null;
  }

  /**
   * Initializes or returns the active signing key bundle.
   */
  public async getSigningKeyBundle(): Promise<SigningKeyBundle> {
    if (this.activeBundle) {
      return this.activeBundle;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = this.initKeyBundle();
    try {
      this.activeBundle = await this.initPromise;
      return this.activeBundle;
    } finally {
      this.initPromise = null;
    }
  }

  private async initKeyBundle(): Promise<SigningKeyBundle> {
    const kid = (process.env.JWT_KEY_ID || 'veyra-key-1').trim();
    const privPem = this.loadPemSource(process.env.JWT_PRIVATE_KEY, process.env.JWT_PRIVATE_KEY_PATH);
    const pubPem = this.loadPemSource(process.env.JWT_PUBLIC_KEY, process.env.JWT_PUBLIC_KEY_PATH);

    if (privPem) {
      try {
        const privateKey = await jose.importPKCS8(privPem, VEYRA_JWT_ALGORITHM);
        let publicKey: any;

        if (pubPem) {
          publicKey = await jose.importSPKI(pubPem, VEYRA_JWT_ALGORITHM);
        } else {
          // Derive public key from private key using Node crypto
          const privKeyObj = crypto.createPrivateKey(privPem);
          const pubKeyObj = crypto.createPublicKey(privKeyObj);
          const derivedPubPem = pubKeyObj.export({ type: 'spki', format: 'pem' }) as string;
          publicKey = await jose.importSPKI(derivedPubPem, VEYRA_JWT_ALGORITHM);
        }

        const rawJwk = await jose.exportJWK(publicKey);
        const jwk: JwkPublicKey = {
          kty: rawJwk.kty || 'RSA',
          n: rawJwk.n || '',
          e: rawJwk.e || 'AQAB',
          kid,
          alg: VEYRA_JWT_ALGORITHM,
          use: 'sig'
        };

        return { privateKey, publicKey, jwk, kid };
      } catch (err: any) {
        console.error('[KeyManager] Failed to import configured RSA key. Falling back to ephemeral key generation.', err.message);
      }
    }

    // Try loading or persisting a shared RSA keypair in PostgreSQL so tokens survive restarts and replicas
    const dbBundle = await this.loadOrPersistDbKeyBundle(kid);
    if (dbBundle) {
      return dbBundle;
    }

    // VYR-055 / GAP-022: Block ephemeral keys in production
    const nodeEnv = (process.env.NODE_ENV || '').toLowerCase();
    if (nodeEnv === 'production' || nodeEnv === 'prod') {
      throw new Error(
        '[KeyManager] FATAL: No RSA signing keys configured. ' +
        'Set JWT_PRIVATE_KEY or JWT_PRIVATE_KEY_PATH for production. (GAP-022)'
      );
    }

    console.warn('[KeyManager] No RSA keys configured — generating ephemeral 2048-bit keypair. Tokens will not survive restarts.');
    const { publicKey, privateKey } = await jose.generateKeyPair(VEYRA_JWT_ALGORITHM, {
      modulusLength: 2048,
      extractable: true
    });

    const rawJwk = await jose.exportJWK(publicKey);
    const jwk: JwkPublicKey = {
      kty: rawJwk.kty || 'RSA',
      n: rawJwk.n || '',
      e: rawJwk.e || 'AQAB',
      kid,
      alg: VEYRA_JWT_ALGORITHM,
      use: 'sig'
    };

    return { privateKey, publicKey, jwk, kid };
  }

  private async loadOrPersistDbKeyBundle(kid: string): Promise<SigningKeyBundle | null> {
    try {
      await query(`
        CREATE TABLE IF NOT EXISTS veyra_signing_keys (
          kid VARCHAR(128) PRIMARY KEY,
          private_pem TEXT NOT NULL,
          public_pem TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      let res = await query(
        'SELECT private_pem, public_pem FROM veyra_signing_keys WHERE kid = $1 LIMIT 1',
        [kid]
      );

      if (!res || res.rows.length === 0) {
        const { publicKey: generatedPub, privateKey: generatedPriv } = crypto.generateKeyPairSync('rsa', {
          modulusLength: 2048,
          publicKeyEncoding: { type: 'spki', format: 'pem' },
          privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        });

        await query(
          `INSERT INTO veyra_signing_keys (kid, private_pem, public_pem)
           VALUES ($1, $2, $3)
           ON CONFLICT (kid) DO NOTHING`,
          [kid, generatedPriv, generatedPub]
        );

        res = await query(
          'SELECT private_pem, public_pem FROM veyra_signing_keys WHERE kid = $1 LIMIT 1',
          [kid]
        );
      }

      const row = res?.rows?.[0];
      if (!row?.private_pem || !row?.public_pem) {
        return null;
      }

      const privateKey = await jose.importPKCS8(row.private_pem, VEYRA_JWT_ALGORITHM);
      const publicKey = await jose.importSPKI(row.public_pem, VEYRA_JWT_ALGORITHM);
      const rawJwk = await jose.exportJWK(publicKey);
      const jwk: JwkPublicKey = {
        kty: rawJwk.kty || 'RSA',
        n: rawJwk.n || '',
        e: rawJwk.e || 'AQAB',
        kid,
        alg: VEYRA_JWT_ALGORITHM,
        use: 'sig',
      };

      console.log(`[KeyManager] Loaded persistent RSA signing keypair from PostgreSQL (kid: ${kid}).`);
      return { privateKey, publicKey, jwk, kid };
    } catch (err: any) {
      console.warn('[KeyManager] PostgreSQL signing key persistence unavailable:', err?.message || err);
      return null;
    }
  }

  /**
   * Returns active Key ID.
   */
  public async getActiveKeyId(): Promise<string> {
    const bundle = await this.getSigningKeyBundle();
    return bundle.kid;
  }

  /**
   * Registers a retired/previous public key to be published in JWKS during rotation.
   */
  public async addRotatedPublicKey(pubPemOrJwk: string | JwkPublicKey, kid: string): Promise<void> {
    if (typeof pubPemOrJwk === 'object') {
      this.rotatedJwks.set(kid, { ...pubPemOrJwk, kid, alg: VEYRA_JWT_ALGORITHM, use: 'sig' });
      return;
    }

    const cleaned = this.cleanPem(pubPemOrJwk);
    const publicKey = await jose.importSPKI(cleaned, VEYRA_JWT_ALGORITHM);
    const rawJwk = await jose.exportJWK(publicKey);
    const jwk: JwkPublicKey = {
      kty: rawJwk.kty || 'RSA',
      n: rawJwk.n || '',
      e: rawJwk.e || 'AQAB',
      kid,
      alg: VEYRA_JWT_ALGORITHM,
      use: 'sig'
    };
    this.rotatedJwks.set(kid, jwk);
  }

  /**
   * Key IDs removed by emergency revocation (comma-separated env list).
   */
  private revokedKeyIds(): Set<string> {
    return new Set(
      (process.env.JWT_REVOKED_KEY_IDS || '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    );
  }

  /**
   * Produces RFC 7517 JSON Web Key Set containing active and retired public keys.
   */
  public async getJwks(): Promise<JwksResponse> {
    const active = await this.getSigningKeyBundle();
    const revoked = this.revokedKeyIds();

    if (revoked.has(active.kid)) {
      console.warn(`[KeyManager] Active signing key "${active.kid}" is revoked; it is withheld from JWKS and tokens signed with it will be rejected.`);
    }

    const keys: JwkPublicKey[] = revoked.has(active.kid) ? [] : [active.jwk];

    // Include previously configured rotated key if defined via environment
    const prevPem = this.loadPemSource(process.env.JWT_PREVIOUS_PUBLIC_KEY, process.env.JWT_PREVIOUS_PUBLIC_KEY_PATH);
    const prevKid = (process.env.JWT_PREVIOUS_KEY_ID || '').trim();
    if (prevPem && prevKid && !this.rotatedJwks.has(prevKid)) {
      try {
        await this.addRotatedPublicKey(prevPem, prevKid);
      } catch (err: any) {
        console.warn(`[KeyManager] Failed to load previous public key for rotation: ${err.message}`);
      }
    }

    for (const rotated of this.rotatedJwks.values()) {
      if (rotated.kid !== active.kid && !revoked.has(rotated.kid)) {
        keys.push(rotated);
      }
    }

    return { keys };
  }
}

export const keyManager = new KeyManager();
