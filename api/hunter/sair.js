'use strict';
const h = require('../_lib/hunter');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return h.redirect(res, '/hunter', 303);
  if (!h.sameOrigin(req)) return h.send(res, 403, 'Origem inválida.');
  return h.redirect(res, '/hunter/login', 303, { 'Set-Cookie': h.sessionCookie('', 0) });
};
