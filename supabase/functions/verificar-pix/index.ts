// Yellow Box Esportes — confirma o pagamento no Mercado Pago e emite o ingresso no servidor.
import { fail, handleOptions, json, readJson } from '../_shared/http.ts';
import { bearerToken, verifySession } from '../_shared/auth.ts';
import { creditPayment } from '../_shared/credit.ts';

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return fail(405, 'Metodo nao permitido');

  const body = await readJson<{ paymentId?: string | number; game_id?: number; session_token?: string }>(req);
  if (!body) return fail(400, 'JSON invalido');
  const session = await verifySession(bearerToken(req) || body.session_token);
  if (!session) return fail(401, 'Sessao invalida ou expirada. Entre novamente.');

  const paymentId = String(body.paymentId || '').trim();
  if (!/^\d+$/.test(paymentId)) return fail(400, 'paymentId invalido');
  const gameId = Number(body.game_id);

  try {
    const result = await creditPayment(paymentId, { gameId, email: session.email });
    return json(result);
  } catch (err) {
    console.error('verificar-pix:', err);
    return fail(403, err instanceof Error ? err.message : 'Pagamento nao validado');
  }
});
