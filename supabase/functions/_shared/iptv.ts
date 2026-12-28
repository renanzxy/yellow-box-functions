// Yellow Box Esportes — resolucao automatica partida -> canal HLS no provedor IPTV.
// Nenhuma credencial do provedor sai da Edge Function: o navegador recebe apenas
// a URL HLS assinada (_edge/...?lvtoken=...) devolvida pelo proprio provedor.
import { env } from './http.ts';

export interface Game {
  id: number;
  title: string;
  category: string | null;
  date: string | null;
  time: string | null;
  price: string | number | null;
  stream_url: string | null;
}

interface LiveStream {
  stream_id: number;
  name: string;
  stream_type?: string;
  category_id?: string | number;
  epg_channel_id?: string;
}

interface Programme {
  start: number;
  channel: string;
  title: string;
}

export interface ResolvedStream {
  playback_url: string;
  channel_name: string;
  via: 'epg' | 'jogos_do_dia' | 'override' | 'youtube';
}

const SPORTS_CATEGORIES = new Set([105, 113, 114, 115, 116, 117, 120, 123, 134, 137, 138, 193, 196, 197, 211]);
const STOPWORDS = new Set(['de', 'da', 'do', 'dos', 'das', 'fc', 'ac', 'sc', 'cf', 'ss', 'cd', 'the', 'and', 'united', 'city']);
const MATCH_DAY_CATEGORY = 212;
const ADULT_CATEGORY = 133;

let streamsCache: { at: number; data: LiveStream[] } | null = null;
let epgCache: { at: number; data: Programme[] } | null = null;
const CACHE_MS = 10 * 60 * 1000;

function provider(): { base: URL; username: string; password: string } {
  const base = new URL(env('IPTV_BASE_URL').trim().replace(/\/+$/, ''));
  if (base.protocol !== 'https:' && base.protocol !== 'http:') throw new Error('IPTV_BASE_URL invalida');
  return { base, username: env('IPTV_USERNAME'), password: env('IPTV_PASSWORD') };
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

export function normalize(text: string): string {
  return decodeEntities(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function sidesOf(title: string): [string, string] | null {
  const parts = title.split(/\s+(?:x|vs)\s+/i);
  if (parts.length < 2) return null;
  const left = normalize(parts[0]);
  const right = normalize(parts.slice(1).join(' '));
  return left && right ? [left, right] : null;
}

function significantTokens(side: string): string[] {
  return side.split(' ').filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

function teamMatches(text: string, sides: [string, string]): boolean {
  if (text.includes(sides[0]) && text.includes(sides[1])) return true;
  const tokensOfText = new Set(text.split(' '));
  return sides.every((side) => {
    const tokens = significantTokens(side);
    if (!tokens.length) return false;
    const needed = Math.ceil(tokens.length / 2);
    return tokens.filter((t) => tokensOfText.has(t)).length >= needed;
  });
}

async function getLiveStreams(): Promise<LiveStream[]> {
  if (streamsCache && Date.now() - streamsCache.at < CACHE_MS) return streamsCache.data;
  const { base, username, password } = provider();
  const url = new URL('/player_api.php', base);
  url.searchParams.set('username', username);
  url.searchParams.set('password', password);
  url.searchParams.set('action', 'get_live_streams');
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`player_api.php: HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('player_api.php: resposta invalida');
  streamsCache = { at: Date.now(), data: data as LiveStream[] };
  return streamsCache.data;
}

async function getEpg(): Promise<Programme[]> {
  if (epgCache && Date.now() - epgCache.at < CACHE_MS) return epgCache.data;
  const { base, username, password } = provider();
  const url = new URL('/xmltv.php', base);
  url.searchParams.set('username', username);
  url.searchParams.set('password', password);
  const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`xmltv.php: HTTP ${res.status}`);
  const xml = await res.text();
  const programmes: Programme[] = [];
  const block = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/g;
  const titleRe = /<title[^>]*>([\s\S]*?)<\/title>/;
  for (const m of xml.matchAll(block)) {
    const attrs = m[1];
    const startRaw = /start="(\d{14})/.exec(attrs)?.[1];
    const channel = /channel="([^"]*)"/.exec(attrs)?.[1];
    const titleRaw = titleRe.exec(m[2])?.[1];
    if (!startRaw || !channel || !titleRaw) continue;
    const start = Date.UTC(
      Number(startRaw.slice(0, 4)),
      Number(startRaw.slice(4, 6)) - 1,
      Number(startRaw.slice(6, 8)),
      Number(startRaw.slice(8, 10)),
      Number(startRaw.slice(10, 12)),
      Number(startRaw.slice(12, 14)),
    );
    programmes.push({ start, channel, title: decodeEntities(titleRaw) });
  }
  epgCache = { at: Date.now(), data: programmes };
  return programmes;
}

// Horarios do site estao em America/Sao_Paulo (UTC-3, sem DST desde 2019).
function kickoffUtc(game: Game): { ms: number; hhmm: string } {
  const time = /^(\d{1,2}):(\d{2})/.exec(game.time || '') ?? ['', '20', '00'];
  const hh = Number(time[1]);
  const mm = Number(time[2]);
  const brtNow = new Date(Date.now() - 3 * 3600 * 1000);
  let year = brtNow.getUTCFullYear();
  let month = brtNow.getUTCMonth() + 1;
  let day = brtNow.getUTCDate();
  const date = (game.date || '').trim();
  const dmy = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/.exec(date);
  if (dmy) {
    day = Number(dmy[1]);
    month = Number(dmy[2]);
    if (dmy[3]) year = Number(dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]);
  } else if (/amanh/i.test(date)) {
    brtNow.setUTCDate(brtNow.getUTCDate() + 1);
    day = brtNow.getUTCDate();
    month = brtNow.getUTCMonth() + 1;
    year = brtNow.getUTCFullYear();
  }
  let ms = Date.UTC(year, month - 1, day, hh + 3, mm);
  const drift = ms - Date.now();
  if (drift > 200 * 86400 * 1000) ms = Date.UTC(year - 1, month - 1, day, hh + 3, mm);
  else if (drift < -200 * 86400 * 1000) ms = Date.UTC(year + 1, month - 1, day, hh + 3, mm);
  return { ms, hhmm: `${String(hh).padStart(2, '0')}h${String(mm).padStart(2, '0')}` };
}

function quality(stream: LiveStream): number {
  if (/\u00b2/.test(stream.name)) return 0;
  if (/\bHD\b/i.test(stream.name) && !/FHD/i.test(stream.name)) return 4;
  if (/\bSD\b/i.test(stream.name)) return 3;
  if (/FHD/i.test(stream.name)) return 1;
  return 2;
}

function isPlayableChannel(stream: LiveStream): boolean {
  if (stream.stream_type && stream.stream_type !== 'live') return false;
  if (Number(stream.category_id) === ADULT_CATEGORY) return false;
  if (/\u00b2|4K/i.test(stream.name)) return false;
  if (!/\b(HD|FHD|SD)\b/i.test(stream.name)) return false;
  return true;
}

function bestForEpgChannel(streams: LiveStream[], channelId: string): LiveStream | null {
  return streams
    .filter((s) => s.epg_channel_id === channelId && isPlayableChannel(s))
    .sort((a, b) =>
      (SPORTS_CATEGORIES.has(Number(b.category_id)) ? 1 : 0) - (SPORTS_CATEGORIES.has(Number(a.category_id)) ? 1 : 0) ||
      quality(b) - quality(a) ||
      a.name.localeCompare(b.name),
    )[0] ?? null;
}

function isReplay(title: string): boolean {
  return /\b(vt\s*-|retrospectiva|resumo|replay|melhores momentos)\b/i.test(title);
}

// Retorna candidatos em ordem de confianca: guia EPG -> fluxo por partida -> override do admin.
export async function resolveCandidates(game: Game): Promise<{ ids: number[]; directUrl: string | null; via: ResolvedStream['via'] | null }> {
  const sides = sidesOf(game.title);
  const kickoff = kickoffUtc(game);
  const streams = await getLiveStreams();
  const ids: number[] = [];
  let via: ResolvedStream['via'] | null = null;

  if (sides) {
    try {
      const programmes = await getEpg();
      // Ate 3h do horario do site: casamento por tokens (nomes abreviados no guia).
      // Ate 14h: somente titulo integral das duas equipes, cobrindo transmissoes
      // em diferido do mesmo dia sem confundir com reruns de outras rodadas.
      const SLACK = 3 * 3600 * 1000;
      const WIDE = 14 * 3600 * 1000;
      const candidates = programmes
        .filter((p) => {
          const delta = Math.abs(p.start - kickoff.ms);
          if (delta > WIDE || isReplay(p.title)) return false;
          const text = normalize(p.title);
          return delta <= SLACK ? teamMatches(text, sides) : text.includes(sides[0]) && text.includes(sides[1]);
        })
        .sort((a, b) =>
          (Math.abs(a.start - kickoff.ms) > SLACK ? 1 : 0) - (Math.abs(b.start - kickoff.ms) > SLACK ? 1 : 0) ||
          Math.abs(a.start - kickoff.ms) - Math.abs(b.start - kickoff.ms),
        );
      for (const p of candidates) {
        const stream = bestForEpgChannel(streams, p.channel);
        if (stream && !ids.includes(stream.stream_id)) {
          ids.push(stream.stream_id);
          via = 'epg';
          if (ids.length >= 4) break;
        }
      }
    } catch (err) {
      console.error('EPG indisponivel, usando fallback por partida:', err);
    }

    const matchHour = Number(kickoff.hhmm.slice(0, 2));
    const matchMin = Number(kickoff.hhmm.slice(3, 5));
    const targetMinutes = matchHour * 60 + matchMin;
    const dayStreams = streams
      .filter((s) => Number(s.category_id) === MATCH_DAY_CATEGORY)
      .filter((s) => {
        const m = /(\d{1,2})h(\d{2})/.exec(s.name);
        if (!m) return false;
        const diff = Math.abs(Number(m[1]) * 60 + Number(m[2]) - targetMinutes);
        const wrapped = Math.min(diff, 1440 - diff);
        return wrapped <= 45;
      })
      .filter((s) => teamMatches(normalize(s.name), sides))
      .sort((a, b) => (/- FHD \d+/.test(a.name) ? 1 : 0) - (/- FHD \d+/.test(b.name) ? 1 : 0));
    for (const s of dayStreams) {
      if (!ids.includes(s.stream_id)) {
        ids.push(s.stream_id);
        via = via ?? 'jogos_do_dia';
        if (ids.length >= 8) break;
      }
    }
  }

  let directUrl: string | null = null;
  if (game.stream_url) {
    const raw = game.stream_url.trim();
    const { base, username, password } = provider();
    let handledAsUrl = false;
    try {
      const u = new URL(raw);
      const m = new RegExp(`^/live/${username}/${password}/(\\d+)\\.(?:m3u8|ts)$`).exec(u.pathname);
      if (u.hostname === base.hostname && m) {
        const id = Number(m[1]);
        if (!ids.includes(id)) {
          ids.unshift(id);
          via = 'override';
        }
        handledAsUrl = true;
      } else if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password) {
        directUrl = raw;
        via = via ?? 'override';
        handledAsUrl = true;
      }
    } catch {
      // Nao e URL: trata abaixo como nome de canal (ex: "ESPN", "SporTV 2", "Premiere")
    }

    if (!handledAsUrl && raw.length >= 2) {
      const wanted = normalize(raw);
      const matchingChannels = streams
        .filter((s) => isPlayableChannel(s) && normalize(s.name).includes(wanted))
        .sort((a, b) =>
          (SPORTS_CATEGORIES.has(Number(b.category_id)) ? 1 : 0) - (SPORTS_CATEGORIES.has(Number(a.category_id)) ? 1 : 0) ||
          quality(b) - quality(a) ||
          a.name.localeCompare(b.name),
        );
      for (const ch of matchingChannels.slice(0, 4)) {
        if (!ids.includes(ch.stream_id)) {
          ids.push(ch.stream_id);
          via = via ?? 'override';
        }
      }
    }
  }

  return { ids, directUrl, via };

}

// Converte /live/<user>/<pass>/<id>.m3u8 na URL assinada efemera do provedor, sem credenciais.
export async function signedPlaybackUrl(streamId: number): Promise<{ url: string; channelName: string } | null> {
  const { base, username, password } = provider();
  const channelUrl = new URL(`/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${streamId}.m3u8`, base);
  const res = await fetch(channelUrl, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(12000),
    headers: { Accept: 'application/vnd.apple.mpegurl, application/x-mpegurl, */*' },
  });
  const location = res.headers.get('location');
  if (!location) return null;
  const signed = new URL(location, base);
  signed.protocol = 'https:';
  if (signed.hostname !== base.hostname && !signed.hostname.endsWith(`.${base.hostname}`)) return null;
  const candidate = signed.toString();
  if (candidate.includes(username) || candidate.includes(password)) return null;

  const check = await fetch(candidate, {
    method: 'GET',
    headers: { Range: 'bytes=0-128' },
    signal: AbortSignal.timeout(12000),
  });
  if (!check.ok) return null;
  const head = (await check.text()).slice(0, 64);
  if (!head.startsWith('#EXTM3U')) return null;
  return { url: candidate, channelName: String(streamId) };
}

export async function resolveStream(game: Game): Promise<ResolvedStream | null> {
  const { ids, directUrl, via } = await resolveCandidates(game);
  const streams = await getLiveStreams();
  const nameById = new Map(streams.map((s) => [s.stream_id, s.name]));

  for (const id of ids) {
    try {
      const signed = await signedPlaybackUrl(id);
      if (signed) {
        return {
          playback_url: signed.url,
          channel_name: nameById.get(id) ?? signed.channelName,
          via: via ?? 'epg',
        };
      }
    } catch (err) {
      console.error(`Canal ${id} indisponivel:`, err);
    }
  }

  if (directUrl) {
    const yt = /(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|live\/|shorts\/))([^&?/\s]+)/.exec(directUrl)?.[1];
    if (yt) return { playback_url: `https://www.youtube.com/embed/${yt}?autoplay=1`, channel_name: 'YouTube', via: 'youtube' };
    return { playback_url: directUrl, channel_name: 'Transmissao externa', via: 'override' };
  }
  return null;
}
