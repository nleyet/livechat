'use strict';

// Chargé dans tous les cadres, mais n'agit que dans le lecteur TikTok, qui n'a
// ni réglage de volume ni moyen d'écarter ce qui recouvre la vidéo.
(() => {
  if (window === top || !location.pathname.includes('/player/v1/')) return;

  let volume = 0;
  const apply = () => {
    for (const media of document.querySelectorAll('video, audio')) {
      if (media.volume !== volume) media.volume = volume;
    }
  };
  addEventListener('message', ({ source, data }) => {
    if (source !== parent || typeof data?.livechatVolume !== 'number') return;
    volume = data.livechatVolume;
    apply();
  });
  for (const event of ['loadedmetadata', 'play', 'volumechange']) document.addEventListener(event, apply, true);

  // En Europe, une demande de cookies recouvre la vidéo. On ne garde que la
  // vidéo, sans répondre à la demande : rien n'est accepté.
  setInterval(() => {
    for (const banner of document.querySelectorAll('tiktok-cookie-banner')) banner.style.setProperty('display', 'none', 'important');
    for (let kept = document.querySelector('video'); kept && kept !== document.body; kept = kept.parentElement) {
      kept.style.removeProperty('display');
      for (const other of kept.parentElement.children) {
        if (other !== kept) other.style.setProperty('display', 'none', 'important');
      }
    }
  }, 200);
})();
