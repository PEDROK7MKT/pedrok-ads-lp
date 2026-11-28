# PK7 Hunter AI: painel privado

**Endereço:** https://www.pk7.com.br/hunter
Esta pasta `docs/` não vai para o ar: o `.vercelignore` a exclui do deploy.

## Como funciona
- `/hunter` não tem arquivo estático. A Vercel reescreve a rota para Vercel Functions em Node (`api/hunter/*.js`), e cada função **confere a sessão no servidor** antes de devolver qualquer coisa.
  - Sem sessão válida, o servidor responde **302 para `/hunter/login`**.
  - Isso vale também para o endereço direto `/api/hunter/painel`.
- **Login:** usuário e senha vindos de variáveis de ambiente, com comparação em tempo constante.
  - Cada tentativa errada espera cerca de 1 s.
  - Se as variáveis não existirem ou a senha tiver menos de 16 caracteres, **nenhum login é aceito**.
- **Sessão:** cookie `__Host-pk7_hunter` assinado com HMAC-SHA256, com validade de 12 h.
  - É `HttpOnly`, `Secure` e `SameSite=Strict`.
  - Trocar a senha derruba todas as sessões abertas.
- **Dados:** a função chama `GET {HUNTER_API_URL}?token={HUNTER_API_TOKEN}&recurso=metrics` **só no servidor**.
  - O resultado fica em cache por 60 s; o botão "Atualizar" força uma nova consulta.
  - URL e token nunca chegam ao navegador.
  - Se a API falhar ou vier vazia, o painel diz isso e mostra "Sem dados ainda". Nenhum número é inventado.
  - Se já houver um dado real recebido na última hora, ele continua na tela, com um aviso.
- **Proteções:**
  - `noindex,nofollow` na página e no cabeçalho `X-Robots-Tag`;
  - `Disallow: /hunter` e `Disallow: /api/` no `robots.txt`;
  - `Cache-Control: private, no-store`;
  - HTTPS obrigatório (Vercel + HSTS);
  - checagem de origem em todo POST;
  - todo texto vindo da API é escapado, e links só aceitam `http(s)`, `tel:` e `mailto:`.

## Variáveis de ambiente
Ficam em **Vercel → projeto `pedrok-ads-lp` → Settings → Environment Variables**, no ambiente **Production**. Marque cada uma como *Sensitive*.

| Variável | O que é |
|---|---|
| `HUNTER_USER` | O único usuário autorizado (pode ser um e-mail). Maiúsculas e minúsculas não importam. |
| `HUNTER_PASSWORD` | Senha forte, **mínimo de 16 caracteres**. Use uma gerada pelo gerenciador de senhas. |
| `HUNTER_API_URL` | URL do Web App do Apps Script (`https://script.google.com/macros/s/…/exec`). |
| `HUNTER_API_TOKEN` | Token secreto que o Apps Script confere. |
| `HUNTER_SESSION_SECRET` | Opcional, com 32 caracteres ou mais. Sem ele, a chave da sessão é derivada da senha. |

**Depois de criar ou alterar qualquer variável, faça um Redeploy** (Deployments → último deploy de produção → ⋯ → Redeploy). A Vercel só aplica variáveis novas em deploys novos.

## Como logar
1. Abra https://www.pk7.com.br/hunter.
2. Entre com `HUNTER_USER` e `HUNTER_PASSWORD`.
3. Para sair, use o botão "Sair". A sessão também expira sozinha em 12 h.

## Como trocar o usuário autorizado
Altere `HUNTER_USER` (e, se quiser, `HUNTER_PASSWORD`) na Vercel e faça Redeploy. A sessão antiga deixa de valer, porque o cookie fica preso ao usuário e à senha.

## Contrato da API
Resposta esperada de `recurso=metrics`: `gerado_em`, `metricas` (10 campos), `config` (`cidade`, `segmento`, `modo_envio`) e `top_leads`.
- `taxa_conversao` deve vir como **fração** (0,034 = 3,4 %). Se vier maior que 1, o painel entende que já está em porcentagem.
- Os leads são ordenados por `score`, do maior para o menor.
- A cor do badge segue a `prioridade`: Alta em verde, Média em amarelo, Baixa ou Ignorar em cinza.

No Apps Script, o `doGet(e)` precisa conferir `e.parameter.token`, devolver `ContentService.createTextOutput(JSON.stringify(...)).setMimeType(ContentService.MimeType.JSON)` e estar implantado como **Web App** com acesso "Qualquer pessoa". O token é a proteção.

## Fase 2 (preparada, não implementada)
Os controles do motor serão POSTs autenticados para o Apps Script, usando `callHunter(recurso, { method: 'POST', body })` em `api/_lib/hunter.js`:
- iniciar ou pausar a descoberta;
- aprovar envios;
- editar a configuração.

Cada ação nova deve ser uma função em `api/hunter/` que:
1. chama `hasSession(req)` e `sameOrigin(req)` antes de qualquer coisa;
2. faz o POST pelo servidor.

## Arquivos
- `api/_lib/hunter.js`: sessão, chamada ao Hunter, cache e layout (o `_` faz a Vercel não publicar o arquivo como rota).
- `api/hunter/painel.js`: o painel e o botão "Atualizar".
- `api/hunter/login.js` e `api/hunter/sair.js`: entrar e sair.
- `vercel.json`: rewrites de `/hunter`, `X-Robots-Tag` e `no-store`.
- `fonts/inter-*.woff2`: fonte Inter servida pelo próprio site, por causa do CSP.
