import crypto from 'node:crypto';
import config from '../config/env.js';

const PREFIX = 'enc:v1:';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // 96-bit recommended IV for GCM

/**
 * Check if a stored value is already encrypted with our AES-256-GCM format.
 * @param {string|null|undefined} value
 * @returns {boolean}
 */
export function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

/**
 * Encrypt a sensitive string using AES-256-GCM (random IV + auth tag).
 * Output format: `enc:v1:<ivHex>:<authTagHex>:<cipherHex>`
 * @param {string} plaintext
 * @returns {string}
 */
export function encryptSecret(plaintext) {
  if (!plaintext || typeof plaintext !== 'string') return plaintext;
  if (isEncrypted(plaintext)) return plaintext;

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, config.encryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypt an AES-256-GCM encrypted secret.
 * Backwards-compatible: returns legacy plaintext tokens unchanged if they do not have the `enc:v1:` prefix.
 * @param {string} storedValue
 * @returns {string}
 */
export function decryptSecret(storedValue) {
  if (!storedValue || typeof storedValue !== 'string') return storedValue;
  if (!isEncrypted(storedValue)) return storedValue;

  const parts = storedValue.slice(PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secret format');
  }

  const [ivHex, authTagHex, cipherHex] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const ciphertext = Buffer.from(cipherHex, 'hex');

  const decipher = crypto.createDecipheriv(ALGORITHM, config.encryptionKey, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export default {
  isEncrypted,
  encryptSecret,
  decryptSecret,
};
