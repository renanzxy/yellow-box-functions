// Yellow Box Esportes — unica porta de liberacao do video + trava de 1 tela simultanea.
import { env, fail, handleOptions, json, readJson } from '../_shared/http.ts';
import { insertRow, selectOne } from '../_shared/db.ts';
import { bearerToken, verifySession } from '../_shared/auth.ts';
import { freeTicketId, mpPayment, type Ticket } from '../_shared/credit.ts';
import { resolveStream, type Game } from '../_shared/iptv.ts';

interface UserRow {
  id: number;
  email: string;
  active_device_id?: string | null;
}

async function setActiveDevice(email: string, deviceId: string) {
  const url = `${env('SUPABASE_URL')}/rest/v1/usuarios?email=eq.${encodeURIComponent(email)}`;
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  await fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      apikey: key,
      Authorization: `Bearer ${key}`,
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({ active_device_id: deviceId }),
  });
}

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return fail(405, 'Metodo nao permitido');

  const body = await readJson<{ game_id?: number; session_token?: string; device_id?: string; check_only?: boolean }>(req);
  if (!body) return fail(400, 'JSON invalido');
  const session = await verifySession(bearerToken(req) || body.session_token);
  if (!session) return fail(401, 'Sessao invalida ou expirada. Entre novamente.');

  const deviceId = String(body.device_id || '').trim();

  try {
    if (body.check_only) {
      if (!deviceId) return fail(400, 'Dispositivo nao identificado.');
      const user = await selectOne<UserRow>('usuarios', `email=eq.${encodeURIComponent(session.email)}&limit=1`);
      if (!user || (user.active_device_id && user.active_device_id !== deviceId)) {
        return fail(409, 'Sua conta foi conectada em outro dispositivo. Apenas 1 tela simultanea e permitida.');
      }
      return json({ ok: true });
    }

    const gameId = Number(body.game_id);
    if (!Number.isInteger(gameId) || gameId <= 0) return fail(400, 'Partida invalida');

    const game = await selectOne<Game>('jogos', `id=eq.${gameId}`);
    if (!game) return fail(404, 'Partida nao encontrada');
    const nowIso = new Date().toISOString();
    let ticket = await selectOne<Ticket>(
      'ingressos',
      `user_email=eq.${encodeURIComponent(session.email)}&game_id=eq.${game.id}&expires_at=gt.${encodeURIComponent(nowIso)}&order=expires_at.desc&limit=1`,
    );

    if (!ticket && Number(game.price) <= 0) {
      const freeId = freeTicketId(session.uid, game.id);
      await insertRow<Ticket>('ingressos', {
        user_email: session.email,
        game_id: game.id,
        title: game.title,
        category: game.category,
        date: game.date,
        time: game.time,
        stream_url: game.stream_url || '',
        payment_id: freeId,
        expires_at: new Date(Date.now() + 3 * 3600 * 1000).toISOString(),
        created_at: nowIso,
      }, 'payment_id', 'ignore-duplicates');
      ticket = await selectOne<Ticket>('ingressos', `payment_id=eq.${encodeURIComponent(freeId)}`);
    }

    if (!ticket || ticket.expires_at <= nowIso) return fail(403, 'Voce nao possui ingresso ativo para esta partida.');

    if (ticket.payment_id && !ticket.payment_id.startsWith('free-')) {
      const payment = await mpPayment(ticket.payment_id);
      if (!payment || payment.status !== 'approved') {
        return fail(403, 'Pagamento do ingresso nao esta aprovado.');
      }
    }

    const resolved = await resolveStream(game);
    if (!resolved) return fail(404, 'Transmissao ainda nao informada para esta partida.');

    if (deviceId) {
      await setActiveDevice(session.email, deviceId);
    }

    return json({
      playback_url: resolved.playback_url,
      channel_name: resolved.channel_name,
      via: resolved.via,
      video_type: resolved.via === 'youtube' ? 'youtube' : 'hls',
      expires_at: ticket.expires_at,
    });
  } catch (err) {
    console.error('assistir-transmissao:', err);
    return fail(500, 'Erro ao resolver transmissao');
  }
});
