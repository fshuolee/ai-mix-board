import { ensureRootFolder } from './googleDriveService';

export const VAULT_FILE_NAME = '.keys.vault.json';
const PBKDF2_ITERATIONS = 250_000;

export interface VaultPayload {
  geminiApiKey: string;
  atlasApiKey: string;
  corsProxy: string;
  updatedAt: string;
}

export interface EncryptedVaultEnvelope {
  version: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-256-GCM';
  salt: string;
  iv: string;
  ciphertext: string;
  updatedAt: string;
}

export interface CloudVaultInfo {
  id: string;
  modifiedTime?: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usage: KeyUsage[]
): Promise<CryptoKey> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('目前環境不支援 Web Crypto 加密功能');
  }
  const encoder = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    usage
  );
}

/**
 * Encrypts API keys client-side with PBKDF2-SHA256 + AES-256-GCM.
 * Passphrase is never stored or transmitted.
 */
export async function encryptVaultPayload(
  payload: Omit<VaultPayload, 'updatedAt'>,
  passphrase: string
): Promise<EncryptedVaultEnvelope> {
  const trimmedPass = passphrase.trim();
  if (trimmedPass.length < 4) {
    throw new Error('同步密碼至少需 4 個字元');
  }

  const now = new Date().toISOString();
  const fullPayload: VaultPayload = {
    geminiApiKey: payload.geminiApiKey.trim(),
    atlasApiKey: payload.atlasApiKey.trim(),
    corsProxy: payload.corsProxy.trim(),
    updatedAt: now,
  };

  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(trimmedPass, salt, PBKDF2_ITERATIONS, ['encrypt']);

  const encoded = new TextEncoder().encode(JSON.stringify(fullPayload));
  const encryptedBuffer = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    encoded
  );

  return {
    version: 1,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    cipher: 'AES-256-GCM',
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
    updatedAt: now,
  };
}

/**
 * Decrypts an encrypted vault envelope using the user's sync passphrase.
 */
export async function decryptVaultPayload(
  envelope: EncryptedVaultEnvelope,
  passphrase: string
): Promise<VaultPayload> {
  const trimmedPass = passphrase.trim();
  if (!trimmedPass) {
    throw new Error('請輸入同步密碼');
  }
  if (
    !envelope ||
    envelope.version !== 1 ||
    envelope.cipher !== 'AES-256-GCM' ||
    !envelope.salt ||
    !envelope.iv ||
    !envelope.ciphertext
  ) {
    throw new Error('雲端加密備份格式無效');
  }

  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  const iterations = Number(envelope.iterations) || PBKDF2_ITERATIONS;

  const key = await deriveAesKey(trimmedPass, salt, iterations, ['decrypt']);
  try {
    const decryptedBuffer = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      ciphertext as BufferSource
    );
    const json = new TextDecoder().decode(decryptedBuffer);
    const parsed = JSON.parse(json) as Partial<VaultPayload>;
    return {
      geminiApiKey: typeof parsed.geminiApiKey === 'string' ? parsed.geminiApiKey : '',
      atlasApiKey: typeof parsed.atlasApiKey === 'string' ? parsed.atlasApiKey : '',
      corsProxy: typeof parsed.corsProxy === 'string' ? parsed.corsProxy : '',
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : envelope.updatedAt,
    };
  } catch {
    throw new Error('同步密碼錯誤或資料已損毀');
  }
}

/**
 * Locates the encrypted vault file inside the user's `ai-mix-board` Drive folder.
 */
export async function getCloudVaultInfo(token: string): Promise<CloudVaultInfo | null> {
  const rootFolderId = await ensureRootFolder(token);
  const query = `name = '${VAULT_FILE_NAME}' and '${rootFolderId}' in parents and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
    query
  )}&fields=files(id, modifiedTime)&spaces=drive`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`無法查詢雲端金鑰備份 (${res.status})`);
  }
  const data = await res.json();
  if (data.files && data.files.length > 0) {
    return { id: data.files[0].id, modifiedTime: data.files[0].modifiedTime };
  }
  return null;
}

/**
 * Encrypts the provided API keys and uploads/updates `.keys.vault.json` in Google Drive.
 */
export async function uploadEncryptedVault(
  token: string,
  payload: Omit<VaultPayload, 'updatedAt'>,
  passphrase: string
): Promise<CloudVaultInfo> {
  const envelope = await encryptVaultPayload(payload, passphrase);
  const content = JSON.stringify(envelope, null, 2);
  const existing = await getCloudVaultInfo(token);

  if (existing) {
    const res = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=media&fields=id,modifiedTime`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: content,
      }
    );
    if (!res.ok) {
      throw new Error(`更新雲端加密備份失敗 (${res.status})`);
    }
    const updated = await res.json();
    return { id: updated.id, modifiedTime: updated.modifiedTime };
  }

  const rootFolderId = await ensureRootFolder(token);
  const boundary = `vault_boundary_${Date.now()}`;
  const metadata = JSON.stringify({
    name: VAULT_FILE_NAME,
    parents: [rootFolderId],
    mimeType: 'application/json',
  });
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${content}\r\n` +
    `--${boundary}--`;

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    }
  );
  if (!res.ok) {
    throw new Error(`建立雲端加密備份失敗 (${res.status})`);
  }
  const created = await res.json();
  return { id: created.id, modifiedTime: created.modifiedTime };
}

/**
 * Downloads `.keys.vault.json` from Google Drive and decrypts it locally.
 */
export async function downloadAndDecryptVault(
  token: string,
  passphrase: string
): Promise<VaultPayload> {
  const existing = await getCloudVaultInfo(token);
  if (!existing) {
    throw new Error('Google Drive 尚未建立加密金鑰備份');
  }

  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${existing.id}?alt=media`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!res.ok) {
    throw new Error(`下載雲端加密備份失敗 (${res.status})`);
  }
  const envelope = (await res.json()) as EncryptedVaultEnvelope;
  return decryptVaultPayload(envelope, passphrase);
}
