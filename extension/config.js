// Only routes found in the deployed public bundle are used here.
export const SITE_ORIGIN = 'https://pulso-fila-atendimento.isadoracarolinefreit.chatgpt.site';
export const QUEUE_URL = `${SITE_ORIGIN}/api/queue`;
export const POLL_MS = 10_000;
export const RECOVERY_MS = 30_000;
export const MANUAL_MIN_MS = 10_000;
// /api/queue/stream is registered, but its authenticated protocol is unverified.
// RealtimeChannel is intentionally NOT imported by the production service worker.
export const REALTIME_VERIFIED = false;
