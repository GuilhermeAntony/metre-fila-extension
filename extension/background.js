import { SITE_ORIGIN, RECOVERY_MS } from './config.js';
import { getSnapshot } from './lib/api.js';
import { preferences } from './lib/protocol.js';
import { PollTimer } from './lib/poll-timer.js';
import { playAlert, stopAlert } from './lib/audio.js';
import { QueueMonitor } from './lib/monitor.js';

let monitor;
let effects = Promise.resolve();
function effect(work) {
  const result = effects.then(work);
  effects = result.catch(() => {});
  return result;
}
const granted = () => chrome.permissions.contains({ permissions: ['notifications'] });
const safe = promise => promise.catch(() => {}); // Never log response bodies or identifiers.

// These caches live only for this worker. Update them only after a successful effect.
const persistedSession = new Map();
const actionState = {};
async function saveChangedSession(data) {
  const changed = Object.entries(data)
    .map(([key, value]) => ({ key, value, serialized: JSON.stringify(value) }))
    .filter(({ key, serialized }) => persistedSession.get(key) !== serialized);
  if (!changed.length) return;
  await chrome.storage.session.set(Object.fromEntries(changed.map(({ key, value }) => [key, value])));
  for (const { key, serialized } of changed) persistedSession.set(key, serialized);
}

async function updateAction(state) {
  const position = state.connection === 'connected' ? state.snapshot?.position : null;
  const warning = ['offline', 'reconnecting', 'expired', 'blocked'].includes(state.connection);
  const turn = state.connection === 'connected' && state.snapshot?.shouldAlert;
  const upcoming = state.connection === 'connected' && state.snapshot?.rotation?.isNext;
  const next = {
    text: warning ? '!' : turn ? 'VEZ' : upcoming ? 'PRÓX' : position != null ? (position > 99 ? '99+' : String(position)) : '',
    color: warning ? '#b42318' : turn ? '#166534' : upcoming ? '#075985' : '#c2461a',
    title: warning ? 'Metre — ATENÇÃO: fila sem sincronização. Abra a extensão.' : turn ? 'Metre — É SUA VEZ! Abra o site para atender.' : upcoming ? 'Metre — Você é o próximo da fila' : position != null ? `Metre — ${position}ª posição fixa` : 'Metre — Sem posição sincronizada',
  };
  const setters = { text: 'setBadgeText', color: 'setBadgeBackgroundColor', title: 'setTitle' };
  for (const [key, value] of Object.entries(next)) {
    if (actionState[key] === value) continue;
    await chrome.action[setters[key]]({ [key]: value });
    actionState[key] = value;
  }
}

function refreshIfDue() {
  if (monitor.session.enabled && Date.now() >= monitor.session.nextPollAt) return monitor.refresh();
}
const pollTimer = new PollTimer(() => safe(ready.then(refreshIfDue)));

const ready = (async () => {
  await Promise.all([
    chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
    chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  ]);
  const [saved, local] = await Promise.all([
    chrome.storage.session.get('monitorSession'), chrome.storage.local.get(['preferences', 'monitoringEnabled'])
  ]);
  const prefs = preferences(local.preferences);
  if (!await granted()) { prefs.notifyTurn = false; prefs.notifyNext = false; prefs.notifyChanges = false; prefs.notifyConnection = false; }
  let savedEnabled = local.monitoringEnabled === true;
  // A nonpersonal opt-in survives browser restart. No identity or position does.
  const previousSession = saved.monitorSession ?? (savedEnabled ? { enabled: true } : undefined);
  monitor = new QueueMonitor({ api: getSnapshot, saved: previousSession, prefs, io: {
    save(session, publicState, epoch) {
      const data = structuredClone({ monitorSession: session, publicState });
      return effect(async () => {
        if (epoch !== monitor.epoch) return;
        data.publicState.notificationsGranted = await granted();
        if (epoch !== monitor.epoch) return;
        await saveChangedSession(data);
        if (savedEnabled !== data.monitorSession.enabled) {
          await chrome.storage.local.set({ monitoringEnabled: data.monitorSession.enabled });
          savedEnabled = data.monitorSession.enabled;
        }
        await updateAction(data.publicState);
      });
    },
    clearNotifications(epoch = monitor.epoch) {
      return effect(async () => {
        if (epoch !== monitor.epoch) return;
        await stopAlert();
        if (await granted()) await chrome.notifications.clear('metre-fila');
      });
    },
    notify(kind, epoch) {
      return effect(async () => {
        if (epoch !== monitor.epoch || !await granted() || monitor.prefs.muted) return;
        if (epoch !== monitor.epoch) return;
        const connection = ['connection', 'expired', 'blocked'].includes(kind);
        if (connection && !monitor.prefs.notifyConnection) return;
        if (kind === 'next' && !monitor.prefs.notifyNext) return;
        const titles = { next: 'Você é o próximo da fila', turn: 'É sua vez na fila', change: 'Sua fila foi atualizada',
          connection: 'ATENÇÃO: conexão com o Metre interrompida',
          expired: 'ATENÇÃO: entre novamente no Metre', blocked: 'ATENÇÃO: acompanhamento indisponível' };
        const messages = { next: 'Você é o próximo elegível. Clique para acompanhar no Metre.', turn: 'É SUA VEZ DE ATENDER! Clique aqui para abrir o Metre e conferir sua chamada.',
          change: 'Sua posição fixa ou seu status mudou. Clique aqui para conferir no Metre.',
          connection: 'A fila está SEM SINCRONIZAÇÃO. Você pode perder chamadas. Tentaremos reconectar automaticamente.',
          expired: 'Sua sessão expirou ou o acesso foi negado. Abra o site, faça login e conecte a extensão novamente.',
          blocked: 'Não foi possível validar os dados da fila. Abra a extensão para conferir o problema.' };
        // Sound is owned by the extension; do not depend on the OS notification tone.
        await Promise.allSettled([
          chrome.notifications.create('metre-fila', {
            type: 'basic', iconUrl: 'icons/logo.png', title: titles[kind], message: messages[kind],
            priority: kind === 'change' || kind === 'next' ? 0 : 2, requireInteraction: kind !== 'change' && kind !== 'next', silent: true
          }),
          playAlert()
        ]);
      }).catch(() => {}); // OS/permission denial must never break monitoring.
    },
    schedule(at, epoch = monitor.epoch) {
      return effect(async () => {
        if (epoch !== monitor.epoch) return;
        pollTimer.schedule(at);
        await chrome.alarms.clear('queue-sync');
        if (at === null) await chrome.alarms.clear('queue-recovery');
        else {
          await chrome.alarms.create('queue-sync', { when: Math.max(Date.now() + RECOVERY_MS, at) });
          if (!await chrome.alarms.get('queue-recovery')) await chrome.alarms.create('queue-recovery', { periodInMinutes: RECOVERY_MS / 60_000 });
        }
      });
    }
  } });
  // Alarms are checked on EVERY worker boot; they can disappear across browser restarts.
  if (monitor.session.enabled) await chrome.alarms.create('queue-recovery', { periodInMinutes: RECOVERY_MS / 60_000 });
  else { await chrome.alarms.clear('queue-sync'); await chrome.alarms.clear('queue-recovery'); }
  await monitor.publish();
})();

function isPopup(sender) {
  return sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('popup.html');
}
function isLogin(sender) {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab || !sender.url) return false;
  try { const u = new URL(sender.url); return u.origin === SITE_ORIGIN && ['/login', '/login/'].includes(u.pathname); } catch { return false; }
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  if (message.type === 'SITE_LOGIN' ? !isLogin(sender) : !isPopup(sender)) return false;
  (async () => {
    await ready;
    switch (message.type) {
      case 'GET_STATE': await refreshIfDue(); break;
      case 'CONNECT': await monitor.connect(); break;
      case 'REFRESH': await monitor.refresh({ hide: true }); break;
      case 'DISCONNECT': await monitor.disconnect(); break;
      case 'SITE_LOGIN': await monitor.disconnect('expired', 'Entre no site e conecte novamente para confirmar a conta atual.'); break;
      case 'OPEN_SITE': await chrome.tabs.create({ url: SITE_ORIGIN + '/' }); break;
      case 'TEST_ALERT': {
        if (!await granted()) return { ok: false };
        if (monitor.prefs.muted) return { ok: false };
        await playAlert(); break;
      }
      case 'SET_PREFS': {
        const prefs = preferences({ ...monitor.prefs, ...message.prefs });
        if (!await granted()) { prefs.notifyTurn = false; prefs.notifyNext = false; prefs.notifyChanges = false; prefs.notifyConnection = false; }
        await chrome.storage.local.set({ preferences: prefs });
        await monitor.setPreferences(prefs); break;
      }
      default: return { ok: false, error: 'Ação inválida.' };
    }
    return { ok: true, state: { ...monitor.publicState(), notificationsGranted: await granted() } };
  })().then(respond, () => respond({ ok: false, error: 'Não foi possível completar a ação. Tente novamente.' }));
  return true;
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (!['queue-sync', 'queue-recovery'].includes(alarm.name)) return;
  safe(ready.then(refreshIfDue));
});
chrome.runtime.onStartup.addListener(() => { safe(ready); });
chrome.runtime.onInstalled.addListener(() => { safe(ready); });
chrome.permissions.onRemoved.addListener(permissions => {
  if (permissions.permissions?.includes('notifications')) safe(ready.then(async () => {
    const prefs = { ...monitor.prefs, notifyChanges: false, notifyTurn: false, notifyNext: false, notifyConnection: false };
    await chrome.storage.local.set({ preferences: prefs });
    await monitor.setPreferences(prefs);
  }));
});
// Register listeners synchronously, including when notification permission is absent.
chrome.notifications?.onClicked.addListener(id => {
  if (id === 'metre-fila') safe(chrome.tabs.create({ url: SITE_ORIGIN + '/' }));
});
safe(ready.then(() => monitor.session.enabled ? monitor.refresh() : undefined));
