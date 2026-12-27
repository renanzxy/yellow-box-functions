// Yellow Box Esportes — webhook do Mercado Pago: credita o ingresso mesmo se o navegador fechar.
import { fail, handleOptions, json, readJson } from '../_shared/http.ts';
import { creditPayment } from '../_shared/credit.ts';

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return fail(405, 'Metodo nao permitido');

  const body = await readJson<{ type?: string; action?: string; data?: { id?: string | number }; id?: string | number }>(req);
  if (!body) return fail(400, 'JSON invalido');
  const eventType = body.type || body.action || '';
  if (eventType && eventType !== 'payment' && eventType !== 'payment.updated') return json({ ignored: eventType });

  const paymentId = String(body.data?.id ?? body.id ?? '').trim();
  if (!/^\d+$/.test(paymentId)) return json({ ignored: 'sem payment_id' });

  try {
    const result = await creditPayment(paymentId);
    return json(result);
  } catch (err) {
    console.error('mp-webhook:', err);
    return fail(500, 'Erro ao processar notificacao');
  }
});
