const HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com'];

function youtubeUrl(input) {
  try {
    const url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
    return [...HOSTS, 'youtu.be'].includes(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

export function parseChannel(input) {
  const text = String(input).trim();
  if (/^@[^\s/?#]+$/.test(text)) return { handle: text };
  const url = youtubeUrl(text);
  if (!url || url.hostname === 'youtu.be') return null;
  const [first = '', second = ''] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (first.startsWith('@')) return { handle: first };
  if (first === 'channel' && /^UC[\w-]{22}$/.test(second)) return { channelId: second };
  return null;
}

export function parseVideoId(input) {
  const text = String(input).trim();
  if (!/^(https?:\/\/)?(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(text)) return null;
  const url = youtubeUrl(text);
  if (!url) return null;
  const [first, second] = url.pathname.split('/').filter(Boolean);
  const id = url.hostname === 'youtu.be' ? first
    : first === 'watch' ? url.searchParams.get('v')
    : first === 'live' || first === 'embed' ? second
    : null;
  return /^[\w-]{11}$/.test(id ?? '') ? id : null;
}

async function api(resource, params, key) {
  const url = new URL(`https://www.googleapis.com/youtube/v3/${resource}`);
  url.search = new URLSearchParams(params);
  const response = await fetch(url, { headers: { 'x-goog-api-key': key } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message ?? `YouTube API ${response.status}`);
  return data.items ?? [];
}

export async function lookupChannel({ handle, channelId }, key) {
  const [channel] = await api('channels',
    { part: 'snippet,contentDetails', ...(handle ? { forHandle: handle } : { id: channelId }) }, key);
  if (!channel) return null;
  return { label: handle ?? channel.snippet.title, uploads: channel.contentDetails.relatedPlaylists.uploads };
}

const videos = (ids, key) => api('videos', { part: 'snippet,status,liveStreamingDetails', id: ids.join(',') }, key);

export async function findLive(uploads, key) {
  const items = await api('playlistItems', { part: 'contentDetails', maxResults: '50', playlistId: uploads }, key);
  if (!items.length) return null;
  const started = (v) => v.liveStreamingDetails?.actualStartTime ?? '';
  const [newest] = (await videos(items.map((i) => i.contentDetails.videoId), key))
    .filter((v) => v.snippet.liveBroadcastContent === 'live' && v.status.embeddable)
    .sort((a, b) => started(b).localeCompare(started(a)));
  return newest ? { videoId: newest.id, title: newest.snippet.title } : null;
}

export async function checkVideo(videoId, key) {
  const [video] = await videos([videoId], key);
  const state = video?.snippet.liveBroadcastContent;
  return {
    status: state === 'live' || state === 'upcoming' ? state : 'ended',
    title: video?.snippet.title ?? '',
    embeddable: Boolean(video?.status.embeddable),
  };
}
