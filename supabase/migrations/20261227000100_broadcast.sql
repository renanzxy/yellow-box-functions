-- Yellow Box Esportes — ingressos emitidos somente pelo servidor, idempotentes por payment_id.
ALTER TABLE public.ingressos ADD COLUMN IF NOT EXISTS payment_id text UNIQUE;
CREATE INDEX IF NOT EXISTS ingressos_user_game_exp_idx
  ON public.ingressos (user_email, game_id, expires_at DESC);

ALTER TABLE public.ingressos ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.ingressos FROM anon, authenticated;
GRANT SELECT ON public.ingressos TO anon, authenticated;
-- A lista "Meus Ingressos" continua filtrando por e-mail no cliente; a liberacao do
-- video e feita somente pela Edge Function com sessao assinada e checagem no Mercado Pago.
DROP POLICY IF EXISTS ingressos_select_public ON public.ingressos;
CREATE POLICY ingressos_select_public ON public.ingressos FOR SELECT TO anon, authenticated USING (true);

-- A senha dos usuarios nao pode mais ser lida com a chave publica do site.
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.usuarios FROM anon, authenticated;
