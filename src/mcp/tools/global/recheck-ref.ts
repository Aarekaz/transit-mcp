import { TransitToolError } from './shared';
import type { Planned } from './plan';

const utf8 = new TextEncoder();
const version = 'v1.';
export const REF_LIMIT = 16384;
const MAX_BYTES = 128 * 1024;

async function ticketKey(secret: string) {
  const master = await crypto.subtle.importKey('raw', utf8.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: utf8.encode('transit-mcp'),
    info: utf8.encode('recheck-ref/v1') }, master, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Private client-held snapshot. No rider lookup, public URL or server-side journey record. */
export async function issueRef(trip: Planned, secret: string): Promise<string | undefined> {
  const { steps: _steps, boardings: _boardings, reading: _reading, legs, ...query } = trip;
  const raw = utf8.encode(JSON.stringify({ ...query, legs: legs.map(leg => leg.kind === 'transit' ? { ...leg, sources: [] } : leg) }));
  if (raw.byteLength > MAX_BYTES) return;
  const bytes = await new Response(new Response(raw).body!.pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  if (bytes.byteLength > (REF_LIMIT - 64) * 0.75) return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await ticketKey(secret), bytes);
  return version + encode(iv) + encode(new Uint8Array(sealed));
}

export async function readRef(ref: string, secret: string): Promise<Planned> {
  try {
    if (!ref.startsWith(version) || ref.length > REF_LIMIT) throw new Error();
    const body = ref.slice(version.length);
    const bytes = Uint8Array.from(atob(body.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
    if (encode(bytes) !== body) throw new Error();
    // Only decompress authenticated data from the bounded issuer above.
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await ticketKey(secret), bytes.slice(12));
    const trip: Planned = await new Response(new Response(plain).body!.pipeThrough(new DecompressionStream('gzip'))).json();
    if (Date.now() > Date.parse(trip.departAt) + (trip.windowSeconds + 3600) * 1000) throw new Error();
    return trip;
  } catch {
    throw new TransitToolError('INVALID_ITINERARY', [], 'This recheck reference is invalid or expired. Plan again from the current stop.');
  }
}
