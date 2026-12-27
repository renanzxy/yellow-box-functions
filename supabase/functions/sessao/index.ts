// Yellow Box Esportes — login/cadastro com sessao assinada no servidor (Deno).
import { fail, handleOptions, json, readJson } from '../_shared/http.ts';
import { insertRow, selectOne } from '../_shared/db.ts';
import { signSession } from '../_shared/auth.ts';

interface Usuario {
  id: number;
  name: string;
  email: string;
  pass: string;
}

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return fail(405, 'Metodo nao permitido');

  const body = await readJson<{ mode?: string; email?: string; pass?: string; name?: string }>(req);
  if (!body) return fail(400, 'JSON invalido');
  const email = String(body.email || '').trim().toLowerCase();
  const pass = String(body.pass || '');
  const mode = body.mode === 'register' ? 'register' : 'login';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || pass.length < 4) {
    return fail(400, 'Informe e-mail valido e senha com ao menos 4 caracteres');
  }

  try {
    if (mode === 'register') {
      const name = String(body.name || '').trim();
      if (name.length < 2) return fail(400, 'Informe seu nome');
      const existing = await selectOne<Usuario>('usuarios', `email=eq.${encodeURIComponent(email)}`);
      if (existing) return fail(409, 'Este e-mail ja possui cadastro. Clique em "Entrar".');
      const created = await insertRow<Usuario>('usuarios', { name, email, pass });
      const token = await signSession(created);
      return json({ token, user: { id: created.id, name: created.name, email: created.email } });
    }

    const found = await selectOne<Usuario>(
      'usuarios',
      `email=eq.${encodeURIComponent(email)}&pass=eq.${encodeURIComponent(pass)}`,
    );
    if (!found) return fail(401, 'E-mail ou senha incorretos.');
    const token = await signSession(found);
    return json({ token, user: { id: found.id, name: found.name, email: found.email } });
  } catch (err) {
    console.error('sessao:', err);
    return fail(500, 'Erro interno ao autenticar');
  }
});
