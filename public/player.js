import { readPlayerMessage, playerView } from './lib.js';

const ORIGIN = 'https://www.youtube-nocookie.com';
const REVEAL_MS = 4000; // the embed shows its own shading for a few seconds after it starts
const STUCK_MS = 7000;
const IDLE_MS = 3000;

function makeFrame({ videoId, title }) {
  const frame = document.createElement('iframe');
  frame.title = title;
  // No allow-popups: the player cannot open anything.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
  frame.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture; remote-playback';
  frame.allowFullscreen = true;
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  frame.src = `${ORIGIN}/embed/${encodeURIComponent(videoId)}?autoplay=1&mute=1&playsinline=1&rel=0&enablejsapi=1`;
  return frame;
}

export function mountPlayer(host) {
  host.append(document.querySelector('#player-template').content.cloneNode(true));
  return createPlayer(host.querySelector('.player'));
}

// Used by the audience screen and the admin preview. The embed is only a picture; everything touched is ours.
export function createPlayer(root) {
  const stage = root.querySelector('.stage');
  const volume = root.querySelector('.volume');
  let video = null;
  let frame = null;
  let info;
  let revealed;
  let heard;
  let revealTimer;
  let stuckTimer;
  let idleTimer;
  let wakeLock = null;
  let pointer = 'mouse';

  const post = (message) => frame?.contentWindow?.postMessage(JSON.stringify(message), ORIGIN);
  const send = (func, ...args) => post({ event: 'command', func, args });

  function keepAwake() {
    const wanted = video && document.visibilityState === 'visible';
    if (wanted && (!wakeLock || wakeLock.released)) {
      wakeLock = { released: false }; // placeholder so a second call does not ask again
      navigator.wakeLock?.request('screen').then((lock) => { wakeLock = lock; }).catch(() => { wakeLock = null; });
    } else if (!video && wakeLock) {
      wakeLock.release?.().catch(() => {});
      wakeLock = null;
    }
  }

  function render() {
    root.dataset.view = video ? playerView(info.state, revealed, info.failed) : 'offline';
    root.dataset.muted = String(info.muted);
    volume.value = info.muted ? 0 : info.volume;
    for (const button of root.querySelectorAll('[data-act=mute]:not(.unmute)')) {
      button.ariaLabel = info.muted ? 'Turn sound on' : 'Mute';
    }
  }

  function load(next) {
    clearTimeout(revealTimer);
    clearTimeout(stuckTimer);
    video = next;
    info = { state: -1, muted: true, volume: 100 };
    revealed = false;
    heard = false;
    revealTimer = null;
    frame = video ? makeFrame(video) : null;
    if (frame) {
      frame.inert = true;
      frame.src += '&controls=0&disablekb=1&iv_load_policy=3';
      // Asks the embed to start reporting its state.
      frame.addEventListener('load', () => post({ event: 'listening' }));
      stuckTimer = setTimeout(() => {
        // Heard from it but not playing: autoplay was blocked, so offer Play. Never heard: just show it.
        if (!heard) revealed = true;
        else if (info.state !== 1) info.state = 2;
        render();
      }, STUCK_MS);
    }
    stage.replaceChildren(...(frame ? [frame] : []));
    keepAwake();
    render();
  }

  function wake() {
    root.classList.add('active');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => root.classList.remove('active'), IDLE_MS);
  }

  // Loading the stream again starts at the newest moment. Seeking cannot: streams with DVR off refuse it.
  const goLive = () => send('loadVideoById', video.videoId);

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (root.requestFullscreen) {
      root.requestFullscreen().then(() => screen.orientation?.lock?.('landscape')).catch(() => {});
    } else {
      root.classList.toggle('theater'); // iPhone cannot make an element full screen
    }
  }

  const actions = {
    // There is no pause control. This is only for starting a video the browser or a media key stopped.
    play: () => {
      if (revealed) goLive();
      else send('playVideo');
    },
    mute: () => {
      if (info.muted) {
        info.volume ||= 100;
        send('unMute');
        send('setVolume', info.volume);
        send('playVideo');
      } else {
        send('mute');
      }
      info.muted = !info.muted;
      render();
    },
    live: goLive,
    reload: () => load(video),
    fullscreen: toggleFullscreen,
  };

  addEventListener('message', (event) => {
    if (!frame || event.origin !== ORIGIN || event.source !== frame.contentWindow) return;
    const change = readPlayerMessage(event.data);
    if (!change) return;
    heard = true;
    Object.assign(info, change);
    if (change.state === 1 && !revealed) revealTimer ??= setTimeout(() => { revealed = true; render(); }, REVEAL_MS);
    render();
  });

  root.addEventListener('click', (event) => {
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (act) actions[act]();
    // A tap on the picture shows the controls, or hides them if they are already up.
    else if (event.target.matches('.surface') && pointer === 'touch' && root.classList.contains('active')) {
      root.classList.remove('active');
      return;
    }
    wake();
  });
  root.addEventListener('pointerdown', (event) => { pointer = event.pointerType; });
  root.addEventListener('dblclick', (event) => { if (event.target.matches('.surface')) toggleFullscreen(); });
  root.addEventListener('pointermove', (event) => { if (event.pointerType === 'mouse') wake(); });
  root.addEventListener('keydown', (event) => {
    wake();
    if (event.key === 'Escape') root.classList.remove('theater');
    if (event.target.closest('button, input')) return; // let controls handle their own keys
    const act = { m: 'mute', f: 'fullscreen' }[event.key.toLowerCase()];
    if (!act || !video) return;
    event.preventDefault();
    actions[act]();
  });
  volume.addEventListener('input', () => {
    info.volume = Number(volume.value);
    info.muted = info.volume === 0;
    send(info.muted ? 'mute' : 'unMute');
    send('setVolume', info.volume);
    render();
  });
  document.addEventListener('visibilitychange', keepAwake);

  load(null);
  return { load };
}
