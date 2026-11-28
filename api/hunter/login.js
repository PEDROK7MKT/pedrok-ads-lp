'use strict';
const h = require('../_lib/hunter');

function form(msg, configured) {
  return h.page('Entrar · PK7 Hunter AI', `<div class="login"><form method="post" action="/hunter/login" autocomplete="on">
<div class="brand"><i></i>PK7 Hunter AI</div>
<h1>Acesso restrito</h1>
<p>Painel privado de prospecção. Entre com o usuário autorizado.</p>
${configured ? '' : '<div class="alert">O acesso ainda não foi configurado no servidor (HUNTER_USER e HUNTER_PASSWORD). Nenhum login é aceito até isso ser feito.</div>'}
<label for="u">Usuário</label><input id="u" name="usuario" autocomplete="username" required maxlength="200" autofocus>
<label for="p">Senha</label><input id="p" name="senha" type="password" autocomplete="current-password" required maxlength="500">
<button class="btn primary" type="submit">Entrar</button>
${msg ? `<div class="err" role="alert">${h.esc(msg)}</div>` : ''}
</form></div>`);
}

module.exports = async (req, res) => {
  const cfg = h.authConfig();
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (h.hasSession(req)) return h.redirect(res, '/hunter');
    return h.send(res, 200, form('', cfg.ok));
  }
  if (req.method !== 'POST') return h.send(res, 405, form('Método não permitido.', cfg.ok), { Allow: 'GET, POST' });
  if (!h.sameOrigin(req)) return h.send(res, 403, form('Origem inválida.', cfg.ok));

  let f = {};
  try { f = await h.readForm(req); } catch { return h.send(res, 400, form('Requisição inválida.', cfg.ok)); }
  if (h.checkCredentials(f.usuario, f.senha)) {
    return h.redirect(res, '/hunter', 303, { 'Set-Cookie': h.sessionCookie(h.signSession(cfg), h.SESSION_TTL_S) });
  }
  await new Promise((r) => setTimeout(r, 900)); // freia tentativa e erro
  return h.send(res, 401, form('Usuário ou senha inválidos.', cfg.ok));
};
