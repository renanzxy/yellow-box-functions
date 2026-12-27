// Yellow Box Esportes — criacao do PIX com preco e partida lidos do banco, nunca do navegador.
import { env, fail, handleOptions, json, readJson } from '../_shared/http.ts';
import { selectOne } from '../_shared/db.ts';
import { bearerToken, verifySession } from '../_shared/auth.ts';
import type { Game } from '../_shared/iptv.ts';

interface PixResponse {
  id: number;
  status: string;
  qr_code?: string;
  qr_code_base64?: string;
  point_of_interaction?: { transaction_data?: { qr_code?: string; qr_code_base64?: string } };
}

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
    const price = Number(game.price);
    if (!Number.isFinite(price) || price <= 0) return fail(400, 'Esta partida nao exige PIX');

    const paymentRes = await fetch('https://api.mercadopago.com/v1/payments', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env('MP_ACCESS_TOKEN')}`,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': `yb-${session.uid}-${game.id}-${Math.floor(Date.now() / 60000)}`,
      },
      body: JSON.stringify({
        transaction_amount: price,
        description: `Yellow Box — ${game.title}`,
        payment_method_id: 'pix',
        payer: { email: session.email },
        external_reference: `${session.uid}:${game.id}`,
        metadata: { game_id: game.id, user_email: session.email, user_id: session.uid },
      }),
      signal: AbortSignal.timeout(25000),
    });
    const payment = await paymentRes.json().catch(() => ({})) as PixResponse & { message?: string; error?: string };
    if (!paymentRes.ok || !payment.id) {
      console.error('cria-pix:', paymentRes.status, payment);
      return fail(502, payment.message || payment.error || `Mercado Pago: HTTP ${paymentRes.status}`);
    }

    const txData = payment.point_of_interaction?.transaction_data;
    return json({
      id: payment.id,
      status: payment.status,
      game_id: game.id,
      qr_code: payment.qr_code ?? txData?.qr_code ?? '',
      qr_code_base64: payment.qr_code_base64 ?? txData?.qr_code_base64 ?? '',
    });
  } catch (err) {
    console.error('cria-pix:', err);
    return fail(500, 'Erro interno ao gerar PIX');
  }
});
