let creating;
async function audioContextExists() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [chrome.runtime.getURL('offscreen.html')] });
  return contexts.length > 0;
}
export async function playAlert() {
  if (!await audioContextExists()) {
    creating ??= chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['AUDIO_PLAYBACK'], justification: 'Emitir um aviso sonoro da fila mesmo com o painel e a aba do site fechados.' }).finally(() => { creating = null; });
    await creating;
  }
  const response = await chrome.runtime.sendMessage({ target: 'metre-audio', type: 'PLAY_AUDIO' });
  if (!response?.ok) throw new Error('audio_unavailable');
}
export async function stopAlert() {
  try {
    if (await audioContextExists()) await chrome.runtime.sendMessage({ target: 'metre-audio', type: 'STOP_AUDIO' });
  } catch { /* Sound failure must never block logout or monitoring. */ }
}
