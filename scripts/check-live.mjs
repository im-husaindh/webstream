// Usage: node --env-file=.dev.vars scripts/check-live.mjs @handle
import { parseChannel, lookupChannel, findLive } from '../src/youtube.js';

const parsed = parseChannel(process.argv[2] ?? '');
const key = process.env.YOUTUBE_API_KEY;
if (!parsed || !key) throw new Error('Need a @handle or channel URL, and YOUTUBE_API_KEY in .dev.vars');
const channel = await lookupChannel(parsed, key);
if (!channel) throw new Error('Channel not found');
const live = await findLive(channel.uploads, key);
console.log(live ? `LIVE ${live.videoId} ${live.title}` : 'NOT LIVE');
