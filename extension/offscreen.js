const tone = new Audio(chrome.runtime.getURL('sounds/alert.wav'));
tone.volume = 0.7;
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('background.js') || message?.target !== 'metre-audio') return false;
  if (message.type === 'STOP_AUDIO') { tone.pause(); tone.currentTime = 0; respond({ ok: true }); return false; }
  if (message.type !== 'PLAY_AUDIO') return false;
  tone.currentTime = 0;
  tone.play().then(() => respond({ ok: true }), () => respond({ ok: false }));
  return true;
});
