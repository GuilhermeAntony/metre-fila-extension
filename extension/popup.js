const $ = (id) => document.getElementById(id);
const STATES = new Set(['disconnected', 'loading', 'connected', 'reconnecting', 'offline', 'expired', 'blocked']);
const LABELS = {
  disconnected: 'Desconectado', loading: 'Carregando', connected: 'Conectado',
  reconnecting: 'Reconectando', offline: 'Offline', expired: 'Sessão expirada', blocked: 'Integração indisponível',
};
const DETAILS = {
  disconnected: 'Entre no site e conecte sua sessão para acompanhar a fila.',
  loading: 'Consultando a conexão com o Metre.',
  connected: 'Acompanhamento ativo. Você pode fechar este painel.',
  reconnecting: 'Tentando recuperar a conexão. Os dados exibidos podem estar desatualizados.',
  offline: 'Sem conexão com o servidor. Os dados exibidos podem estar desatualizados.',
  expired: 'Entre novamente no site e conecte sua sessão.',
  blocked: 'A integração depende de acesso ou configuração do sistema.',
};
const PREFERENCE_IDS = { notifyTurn: 'notify-turn', notifyChanges: 'notify-changes', muted: 'muted' };
const SERVICE_LABELS = { available: 'Disponível', busy: 'Ocupado', paused: 'Pausado', away: 'Ausente' };
let currentState = null;
let busy = false;
let storageRevision = 0;

function showFeedback(message = '') {
  $('feedback').textContent = message;
  $('feedback').hidden = !message;
}

function validState(state) {
  return state && STATES.has(state.connection) && ['periodic', 'realtime'].includes(state.mode)
    && state.preferences && Object.keys(PREFERENCE_IDS).every((key) => typeof state.preferences[key] === 'boolean');
}

function updateControls() {
  const connection = currentState?.connection;
  const needsConnection = ['disconnected', 'expired', 'blocked'].includes(connection);
  $('connect').hidden = !needsConnection;
  $('connect').disabled = busy || connection === 'blocked';
  $('refresh').hidden = needsConnection;
  $('refresh').disabled = busy || !['connected', 'offline', 'reconnecting'].includes(connection);
  $('disconnect').disabled = busy || !currentState || connection === 'disconnected';
  $('disconnect').hidden = connection === 'disconnected' || connection === 'expired';
  for (const id of Object.values(PREFERENCE_IDS)) $(id).disabled = busy || !currentState;
}

function render(state) {
  if (!validState(state)) return false;
  currentState = state;
  const privateDataAllowed = !['disconnected', 'expired', 'blocked'].includes(state.connection);
  const snapshot = privateDataAllowed ? state.snapshot : null;
  const position = Number.isSafeInteger(snapshot?.position) && snapshot.position > 0 ? snapshot.position : null;
  const hasStatus = typeof snapshot?.status === 'string' && snapshot.status.trim().length > 0;
  const stale = ['reconnecting', 'offline'].includes(state.connection) && !!snapshot;
  $('connection').dataset.state = state.connection;
  $('connection-label').textContent = LABELS[state.connection];
  $('mode').textContent = state.mode === 'periodic' ? 'Atualização periódica' : 'Tempo real';
  $('mode').hidden = ['disconnected', 'blocked', 'expired'].includes(state.connection);
  $('turn-call').hidden = state.connection !== 'connected' || snapshot?.shouldAlert !== true;
  $('queue-card').setAttribute('aria-busy', String(state.connection === 'loading'));
  $('position').textContent = position === null ? '—' : String(position);
  $('position').setAttribute('aria-label', position === null ? 'Posição não disponível' : `Posição fixa na fila: ${position}`);
  $('position-caption').textContent = position === null
    ? 'O sistema ainda não informou uma posição.'
    : 'A ordem oficial é preservada; o alerta indica quando é sua vez.';
  $('stale-label').hidden = !stale;
  $('service-status').textContent = hasStatus ? (SERVICE_LABELS[snapshot.status] ?? 'Status não reconhecido') : 'Ainda não disponível';
  const lastSync = privateDataAllowed && typeof state.lastSync === 'number' && Number.isFinite(state.lastSync)
    && state.lastSync > 0 ? new Date(state.lastSync) : null;
  const validDate = lastSync && !Number.isNaN(lastSync.getTime());
  if (validDate) {
    $('last-sync').textContent = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(lastSync);
    $('last-sync').dateTime = lastSync.toISOString();
    $('last-sync').title = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'full', timeStyle: 'long' }).format(lastSync);
  } else {
    $('last-sync').textContent = 'Ainda não realizada';
    $('last-sync').removeAttribute('datetime');
    $('last-sync').removeAttribute('title');
  }
  $('detail').textContent = typeof state.detail === 'string' && state.detail.trim() ? state.detail.slice(0, 500) : DETAILS[state.connection];
  $('periodic-note').hidden = state.mode !== 'periodic' || ['disconnected', 'blocked', 'expired'].includes(state.connection);
  for (const [key, id] of Object.entries(PREFERENCE_IDS)) $(id).checked = state.preferences[key];
  $('permission-label').textContent = state.preferences.muted ? 'Alertas silenciados' : state.notificationsGranted ? 'Notificações permitidas' : 'Permissão necessária';
  updateControls();
  return true;
}

async function send(type, extra = {}) {
  const observedRevision = storageRevision;
  const response = await chrome.runtime.sendMessage({ type, ...extra });
  if (!response?.ok) throw new Error('request_failed');
  // A storage update received while awaiting the response is newer authoritative state.
  if (observedRevision === storageRevision && response.state) render(response.state);
  return response;
}

async function perform(type) {
  if (busy) return;
  busy = true;
  showFeedback();
  updateControls();
  if (type === 'REFRESH') $('refresh').querySelector('span').textContent = 'Atualizando…';
  try {
    await send(type);
    if (type === 'DISCONNECT') showFeedback('Acompanhamento encerrado nesta extensão. A sessão do site é independente.');
  } catch {
    showFeedback('Não foi possível concluir a ação. Tente novamente.');
  } finally {
    busy = false;
    $('refresh').querySelector('span').textContent = 'Atualizar';
    updateControls();
  }
}

$('open-site').addEventListener('click', async () => {
  try { await send('OPEN_SITE'); } catch { showFeedback('Não foi possível abrir o site. Tente novamente.'); }
});
$('connect').addEventListener('click', () => perform('CONNECT'));
$('refresh').addEventListener('click', () => perform('REFRESH'));
$('disconnect').addEventListener('click', () => perform('DISCONNECT'));
$('brand-logo').addEventListener('error', () => { $('brand-logo').hidden = true; });

for (const [key, id] of Object.entries(PREFERENCE_IDS)) {
  $(id).addEventListener('change', async () => {
    if (busy || !currentState) return;
    const enabled = $(id).checked;
    busy = true;
    showFeedback();
    updateControls();
    try {
      // Must be called in this user gesture, before awaiting background messages.
      if (enabled && key !== 'muted') {
        const granted = await chrome.permissions.request({ permissions: ['notifications'] });
        if (!granted) {
          $(id).checked = currentState.preferences[key];
          showFeedback('Notificações não autorizadas. Você pode permitir os alertas ao ativar esta opção novamente.');
          return;
        }
      }
      await send('SET_PREFS', { prefs: { [key]: enabled } });
    } catch {
      $(id).checked = currentState.preferences[key];
      showFeedback('Não foi possível salvar esta preferência. Tente novamente.');
    } finally {
      busy = false;
      updateControls();
    }
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session' || !Object.hasOwn(changes, 'publicState')) return;
  storageRevision += 1;
  if (changes.publicState.newValue) {
    render(changes.publicState.newValue);
  } else {
    // The background may clear all session data during sign-out/account change.
    render({ connection: 'disconnected', mode: 'periodic', snapshot: null, lastSync: null,
      detail: DETAILS.disconnected, preferences: currentState?.preferences ?? { notifyTurn: false, notifyChanges: false, muted: false }, notificationsGranted: false });
  }
});

try {
  await send('GET_STATE');
  if (!currentState) throw new Error('state_unavailable');
} catch {
  $('connection').dataset.state = 'offline';
  $('connection-label').textContent = LABELS.offline;
  $('queue-card').setAttribute('aria-busy', 'false');
  $('detail').textContent = 'Não foi possível consultar a extensão. Feche e abra este painel para tentar novamente.';
  $('permission-label').textContent = 'Indisponível';
  showFeedback('O acompanhamento não pôde ser confirmado.');
}
