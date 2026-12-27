// Yellow Box Esportes — unica porta de liberacao do video: ingresso valido + canal exato da partida.
import { fail, handleOptions, json, readJson } from '../_shared/http.ts';
import { insertRow, selectOne } from '../_shared/db.ts';
import { bearerToken, verifySession } from '../_shared/auth.ts';
import { freeTicketId, mpPayment, type Ticket } from '../_shared/credit.ts';
import { resolveStream, type Game } from '../_shared/iptv.ts';

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return fail(405, 'Metodo nao permitido');

  const body = await readJson<{ game_id?: number; session_token?: string }>(req);
  if (!body) return fail(400, 'JSON invalido');
  const session = await verifySession(bearerToken(req) || body.session_token);
  if (!session) return fail(401, 'Sessao invalida ou expirada. Entre novamente.');

  const gameId = Number(body.game_id);
  if (!Number.isInteger(gameId) || gameId <= 0) return fail(400, 'Partida invalida');

  try {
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
