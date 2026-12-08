import CryptoJS from 'crypto-js';
const VERSION_PREFIX = 'HUSHv2:';
const FILE_PREFIX_V3 = 'HUSHv3:';
const RECOVERY_PREFIX = 'HUSHRECOVERYv2:';
const RECOVERY_KDF_ITERATIONS = 310_000;
function bytesToBase64(bytes: Uint8Array): string { let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary); }
function base64ToBytes(value: string): Uint8Array { return Uint8Array.from(atob(value), c => c.charCodeAt(0)); }
async function deriveRecoveryKey(email: string, pin: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(`${email.trim().toLowerCase()}:${pin}`), 'PBKDF2', false, ['deriveKey']);
  const saltBuffer = salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength) as ArrayBuffer;
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBuffer, iterations: RECOVERY_KDF_ITERATIONS }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function wrapRecoveryKey(masterKey: string, email: string, pin: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveRecoveryKey(email, pin, salt), new TextEncoder().encode(masterKey));
  return RECOVERY_PREFIX + JSON.stringify({ v: 2, kdf: 'PBKDF2-SHA256', iterations: RECOVERY_KDF_ITERATIONS, salt: bytesToBase64(salt), iv: bytesToBase64(iv), data: bytesToBase64(new Uint8Array(ciphertext)) });
}
export async function unwrapRecoveryKey(envelope: string, email: string, pin: string): Promise<string> {
  if (envelope.startsWith(RECOVERY_PREFIX)) {
    const parsed = JSON.parse(envelope.slice(RECOVERY_PREFIX.length)) as { v: number; kdf: string; iterations: number; salt: string; iv: string; data: string };
    if (parsed.v !== 2 || parsed.kdf !== 'PBKDF2-SHA256' || parsed.iterations !== RECOVERY_KDF_ITERATIONS) throw new Error('Không hỗ trợ định dạng khóa khôi phục này.');
    const salt = base64ToBytes(parsed.salt); const iv = base64ToBytes(parsed.iv); const data = base64ToBytes(parsed.data);
    if (salt.length !== 16 || iv.length !== 12 || data.length < 16) throw new Error('Bản khôi phục bị hỏng.');
    const ivBuffer = iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer;
    const dataBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivBuffer }, await deriveRecoveryKey(email, pin, salt), dataBuffer);
    return new TextDecoder().decode(clear);
  }
  if (envelope.startsWith('gAAAAAB')) throw new Error('Hồ sơ cũ cần mở bằng Face ID trước khi đặt lại PIN.');
  return CryptoJS.AES.decrypt(envelope, `${email.trim().toLowerCase()}:${pin}`).toString(CryptoJS.enc.Utf8);
}
export async function createRecoveryProof(masterKey: string, walletAddress: string, challenge: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(masterKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${walletAddress}:${challenge}`));
  return Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, '0')).join('');
}
async function deriveAesGcmKeyV2(masterKey: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(masterKey));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}
async function deriveAesGcmKeyV3(secretKey: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secretKey), 'PBKDF2', false, ['deriveKey']);
  const saltBuffer = salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength) as ArrayBuffer;
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBuffer, iterations: RECOVERY_KDF_ITERATIONS }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function encryptFile(file: File, secretKey: string): Promise<Blob> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveAesGcmKeyV3(secretKey, salt), await file.arrayBuffer());
  const envelope = JSON.stringify({ v: 3, kdf: 'PBKDF2-SHA256', iterations: RECOVERY_KDF_ITERATIONS, salt: bytesToBase64(salt), iv: bytesToBase64(iv), data: bytesToBase64(new Uint8Array(ciphertext)) });
  return new Blob([FILE_PREFIX_V3 + envelope], { type: 'application/octet-stream' });
}
async function readAsDataUrl(data: ArrayBuffer): Promise<string> {
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('Không đọc được tệp đã giải mã.')); reader.readAsDataURL(new Blob([data])); });
}
export async function decryptFile(blob: Blob, secretKey: string, expectedSha256?: string): Promise<string> {
  const buffer = await blob.arrayBuffer();
  if (expectedSha256) {
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    if (hash !== expectedSha256.toLowerCase()) throw new Error('Tệp đã bị thay đổi hoặc hỏng.');
  }
  const text = new TextDecoder().decode(buffer);
  if (text.startsWith(FILE_PREFIX_V3)) {
    const envelope = JSON.parse(text.slice(FILE_PREFIX_V3.length)) as { v: number; kdf: string; iterations: number; salt: string; iv: string; data: string };
    if (envelope.v !== 3 || envelope.kdf !== 'PBKDF2-SHA256' || envelope.iterations !== RECOVERY_KDF_ITERATIONS) throw new Error('Phiên bản tệp không được hỗ trợ.');
    const saltBytes = base64ToBytes(envelope.salt); const ivBytes = base64ToBytes(envelope.iv); const dataBytes = base64ToBytes(envelope.data);
    if (saltBytes.length !== 16 || ivBytes.length !== 12 || dataBytes.length < 16) throw new Error('Tệp đã mã hóa bị hỏng.');
    const iv = ivBytes.buffer.slice(ivBytes.byteOffset, ivBytes.byteOffset + ivBytes.byteLength) as ArrayBuffer;
    const data = dataBytes.buffer.slice(dataBytes.byteOffset, dataBytes.byteOffset + dataBytes.byteLength) as ArrayBuffer;
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await deriveAesGcmKeyV3(secretKey, saltBytes), data);
    return readAsDataUrl(plaintext);
  }
  if (text.startsWith(VERSION_PREFIX)) {
    const envelope = JSON.parse(text.slice(VERSION_PREFIX.length)) as {v:number;iv:string;data:string};
    if (envelope.v !== 2) throw new Error('Phiên bản tệp không được hỗ trợ.');
    const ivBytes = base64ToBytes(envelope.iv);
    const iv = ivBytes.buffer.slice(ivBytes.byteOffset, ivBytes.byteOffset + ivBytes.byteLength) as ArrayBuffer;
    const dataBytes = base64ToBytes(envelope.data);
    const data = dataBytes.buffer.slice(dataBytes.byteOffset, dataBytes.byteOffset + dataBytes.byteLength) as ArrayBuffer;
    const plaintext = await crypto.subtle.decrypt({name:'AES-GCM', iv}, await deriveAesGcmKeyV2(secretKey), data);
    return readAsDataUrl(plaintext);
  }
  const legacy = CryptoJS.AES.decrypt(text, secretKey).toString(CryptoJS.enc.Utf8);
  if (!legacy) throw new Error('Sai khóa hoặc tệp cũ đã bị hỏng.');
  return legacy;
}
