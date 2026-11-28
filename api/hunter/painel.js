'use strict';
const h = require('../_lib/hunter');
const { esc } = h;

const METRICAS = [
  ['empresas_descobertas', 'Empresas descobertas'],
  ['leads_qualificados', 'Leads qualificados'],
  ['auditorias_concluidas', 'Auditorias concluídas'],
  ['emails_preparados', 'E-mails preparados'],
  ['emails_enviados', 'E-mails enviados'],
  ['respostas_recebidas', 'Respostas recebidas'],
  ['interessados', 'Interessados'],
  ['negociacoes', 'Negociações'],
  ['clientes_fechados', 'Clientes fechados'],
  ['taxa_conversao', 'Taxa de conversão'],
];

const TZ = 'America/Sao_Paulo';
const fmtInt = (n) => (n == null ? '—' : new Intl.NumberFormat('pt-BR').format(n));
// contrato: fração (0,034 = 3,4 %). Se o backend já mandar em porcentagem (> 1), usa como está.
const fmtPct = (n) => (n == null ? '—' : new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(n <= 1 ? n * 100 : n) + '%');
function fmtDate(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d)) return null;
  return new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
}

function prioClass(p) {
  const k = String(p || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return ['alta', 'media', 'baixa', 'ignorar'].includes(k) ? 'p-' + k : 'p-baixa';
}

function siteHref(s) {
  if (!s) return null;
  let v = String(s).trim();
  if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
  try { const u = new URL(v); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; }
}

function contato(l) {
  const out = [];
  const tel = String(l.telefone || '').replace(/[^\d+]/g, '');
  if (tel.length >= 8) out.push(`<a href="tel:${esc(tel)}">${esc(l.telefone)}</a>`);
  const mail = String(l.email || '').trim();
  if (/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(mail)) out.push(`<a href="mailto:${esc(mail)}">${esc(mail)}</a>`);
  const site = siteHref(l.site);
  if (site) out.push(`<a href="${esc(site)}" target="_blank" rel="noopener noreferrer nofollow">${esc(String(l.site).replace(/^https?:\/\//i, '').replace(/\/$/, ''))}</a>`);
  return out.length ? out.join('') : '<span class="sub">—</span>';
}

function render(state) {
  const d = state.data;
  const cfg = (d && d.config) || {};
  const gerado = d && fmtDate(d.gerado_em);
  const consultado = state.at ? fmtDate(new Date(state.at).toISOString()) : null;

  const ctx = [
    cfg.cidade ? `<span>Cidade <b>${esc(cfg.cidade)}</b></span>` : '',
    cfg.segmento ? `<span>Segmento <b>${esc(cfg.segmento)}</b></span>` : '',
    cfg.modo_envio ? `<span>Envio <b>${esc(cfg.modo_envio)}</b></span>` : '',
    `<span>Último dado <b>${gerado ? esc(gerado) : '—'}</b></span>`,
  ].join('');

  let alert = '';
  if (state.error) {
    const motivo = {
      nao_configurado: 'A fonte de dados não está configurada no servidor (HUNTER_API_URL e HUNTER_API_TOKEN).',
      timeout: 'O Hunter não respondeu a tempo.',
      http: `O Hunter respondeu com erro (${esc(state.error.msg)}).`,
      json: 'O Hunter respondeu, mas não em JSON. Confira a URL do Web App e o token.',
      vazio: 'O Hunter respondeu sem métricas.',
    }[state.error.code] || `Falha ao consultar o Hunter (${esc(state.error.msg)}).`;
    alert = `<div class="alert">${motivo}${d ? ' Mostrando o último dado real recebido.' : ''}</div>`;
  }

  let body;
  if (!d) {
    body = `<div class="empty"><div class="H">Sem dados ainda</div><p>Assim que o Hunter devolver métricas, elas aparecem aqui. Nenhum número é exibido sem vir da API.</p></div>`;
  } else {
    const cards = METRICAS.map(([k, label]) => {
      const v = d.metricas[k];
      const hl = k === 'clientes_fechados' || k === 'taxa_conversao';
      return `<div class="card${hl ? ' hl' : ''}"><div class="v">${k === 'taxa_conversao' ? fmtPct(v) : fmtInt(v)}</div><div class="l">${label}</div></div>`;
    }).join('');

    const rows = d.leads.map((l) => `<tr>
<td data-l="Empresa"><div><b>${esc(l.empresa)}</b>${l.cidade ? `<div class="sub">${esc(l.cidade)}</div>` : ''}</div></td>
<td data-l="Segmento">${esc(l.segmento || '—')}</td>
<td data-l="Score"><span class="badge ${prioClass(l.prioridade)}" title="Prioridade ${esc(l.prioridade || '—')}">${l.score == null ? '—' : esc(l.score)}<small>${esc(l.prioridade || '')}</small></span></td>
<td data-l="Serviço">${esc(l.servico || '—')}</td>
<td data-l="Estágio">${esc(l.estagio || '—')}</td>
<td data-l="Contato" class="contact"><div>${contato(l)}</div></td></tr>`).join('');

    const tabela = d.leads.length
      ? `<table><thead><tr><th>Empresa</th><th>Segmento</th><th>Score</th><th>Serviço recomendado</th><th>Estágio</th><th>Contato</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="empty"><div class="H">Nenhum lead ainda</div><p>A API não retornou leads em top_leads.</p></div>`;

    body = `<div class="grid">${cards}</div><h2>Melhores leads</h2>${tabela}`;
  }

  return h.page('PK7 Hunter AI', `<header class="top"><div class="wrap">
<div class="brand"><i></i>PK7 Hunter AI</div><div class="ctx">${ctx}</div>
<div class="actions"><form method="post" action="/hunter"><button class="btn primary" type="submit">↻ Atualizar</button></form>
<form method="post" action="/hunter/sair"><button class="btn" type="submit">Sair</button></form></div>
</div></header>
<main class="wrap">
<div class="meta">${consultado ? `Consulta ao Hunter: ${esc(consultado)} (cache de 60 s no servidor)` : 'Ainda sem consulta ao Hunter'}</div>
${alert}${body}
</main>
<footer><div class="wrap">PK7 Hunter AI · painel privado · dados direto do backend do Hunter</div></footer>`);
}

module.exports = async (req, res) => {
  // bloqueio no servidor: sem sessão válida, nada de dado nem de HTML do painel
  if (!h.hasSession(req)) {
    if (req.method === 'POST') return h.redirect(res, '/hunter/login', 303);
    return h.redirect(res, '/hunter/login', 302);
  }
  if (req.method === 'POST') { // botão "Atualizar": força nova consulta e volta (PRG)
    if (!h.sameOrigin(req)) return h.send(res, 403, 'Origem inválida.');
    await h.getMetrics({ force: true });
    return h.redirect(res, '/hunter', 303);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return h.send(res, 405, 'Método não permitido.', { Allow: 'GET, POST' });
  const state = await h.getMetrics();
  return h.send(res, 200, render(state));
};
