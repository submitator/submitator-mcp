// Access tokens as Submitator's API makes them, for tests only: the server
// here opens tokens and never makes one.
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { AccessKeyRing, ISSUER, RESOURCE } from '../src/oauth.js';
import { TEST_KEY } from './helpers.js';

export const KEY = Buffer.alloc(32, 'k');
export const NOW = 1_900_000_000;
export const ring = new AccessKeyRing([KEY]);

export function seal(payload: Record<string, unknown>, key = KEY, typ = 'mcp-at'): string {
  const kid = createHash('sha256').update(key).digest('base64url').slice(0, 8);
  const header = Buffer.from(JSON.stringify({ alg: 'dir', enc: 'A256GCM', kid, typ })).toString('base64url');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(header, 'ascii'));
  const body = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  return [header, '', iv.toString('base64url'), body.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
}

export function accessToken(changes: Record<string, unknown> = {}): string {
  return seal({ iss: ISSUER, aud: RESOURCE, key: TEST_KEY, exp: NOW + 3600, ...changes });
}
