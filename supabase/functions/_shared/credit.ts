// Yellow Box Esportes — credito de ingresso apos aprovacao real no Mercado Pago.
// Usado tanto pelo polling do navegador quanto pelo webhook, com idempotencia por payment_id.
import { env } from './http.ts';
import { insertRow, selectOne } from './db.ts';
import type { Game } from './iptv.ts';

export interface Ticket {
  id: number;
  user_email: string;
  game_id: number | null;
  title: string | null;
  expires_at: string;
  payment_id: string | null;
}

export interface MpPayment {
  id: number;
  status: string;
  transaction_amount: number;
  external_reference?: string | null;
  payer?: { email?: string | null } | null;
  metadata?: Record<string, unknown> | null;
}

export async function mpPayment(paymentId: string): Promise<MpPayment | null> {
  const res = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: {
      Authorization: `Bearer ${env('MP_ACCESS_TOKEN')}`,
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Mercado Pago payments/${paymentId}: HTTP ${res.status}`);
  return await res.json() as MpPayment;
}

export async function creditPayment(
  paymentId: string,
  expected?: { gameId: number; email: string },
): Promise<{ status: string; expires_at?: string }> {
  const payment = await mpPayment(paymentId);
  if (!payment) return { status: 'not_found' };
  if (payment.status !== 'approved') return { status: payment.status };

  const metaGame = Number(payment.metadata?.game_id ?? 0);
  const refGame = Number(String(payment.external_reference || '').split(':')[1] ?? 0);
  const gameId = metaGame || refGame;
  const email = String(payment.metadata?.user_email || payment.payer?.email || '').trim().toLowerCase();
  if (!gameId || !email) throw new Error('Pagamento sem game_id ou e-mail do pagador');

  if (expected && (gameId !== expected.gameId || email !== expected.email.toLowerCase())) {
    throw new Error('Pagamento nao corresponde ao ingresso solicitado');
  }

  const game = await selectOne<Game>('jogos', `id=eq.${gameId}`);
  if (!game) throw new Error(`Jogo ${gameId} nao encontrado`);
  if (Math.abs(Number(payment.transaction_amount) - Number(game.price)) > 0.01) {
    throw new Error('Valor pago divergente do preco da partida');
  }

  const expiresAt = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
  const already = await selectOne<Ticket>('ingressos', `payment_id=eq.${encodeURIComponent(paymentId)}`);
  if (already) return { status: 'approved', expires_at: already.expires_at };

  await insertRow<Ticket>('ingressos', {
    user_email: email,
    game_id: gameId,
    title: game.title,
    category: game.category,
    date: game.date,
    time: game.time,
    stream_url: game.stream_url || '',
    payment_id: paymentId,
    expires_at: expiresAt,
    created_at: new Date().toISOString(),
  }, 'payment_id', 'ignore-duplicates');

  return { status: 'approved', expires_at: expiresAt };
}

// Um ingresso gratuito por partida e dia (BRT), sem renovacao ao clicar repetidamente.
export function freeTicketId(uid: number, gameId: number): string {
  const day = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
  return `free-${uid}-${gameId}-${day}`;
}
