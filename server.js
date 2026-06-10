// ============================================================
// GESTÃO MARKETPLACE — BACKEND (Render.com)
// Intermediário entre o sistema HTML e as APIs de marketplace
// ============================================================
const express  = require('express');
const cors     = require('cors');
const crypto   = require('crypto');
const fetch    = require('node-fetch');
const app      = express();

app.use(express.json());
app.use(cors({ origin: '*' }));

// ============================================================
// CONFIGURAÇÃO — variáveis de ambiente do Render
// ============================================================
const SHOPEE_PARTNER_ID  = process.env.SHOPEE_PARTNER_ID  || '';
const SHOPEE_PARTNER_KEY = process.env.SHOPEE_PARTNER_KEY || '';
const SHOPEE_REDIRECT    = process.env.SHOPEE_REDIRECT_URL || '';
const SHOPEE_HOST        = 'https://partner.shopeemobile.com';
const ML_APP_ID          = process.env.ML_APP_ID      || '';
const ML_SECRET          = process.env.ML_SECRET      || '';
const ML_REDIRECT        = process.env.ML_REDIRECT_URL || '';

// Tokens em memória (renovados automaticamente)
const tokens = {
  shopee: { accessToken: '', refreshToken: '', shopId: '', expiresAt: 0 },
  ml:     { accessToken: '', refreshToken: '', userId: '', expiresAt: 0 }
};

// ============================================================
// SHOPEE — Assinatura HMAC-SHA256
// ============================================================
function shopeeSign(path, timestamp, accessToken, shopId) {
  const base = SHOPEE_PARTNER_ID + path + timestamp + (accessToken || '') + (shopId || '');
  return crypto.createHmac('sha256', SHOPEE_PARTNER_KEY).update(base).digest('hex');
}

function shopeeUrl(path, extra) {
  const ts   = Math.floor(Date.now() / 1000);
  const sign = shopeeSign(path, ts, tokens.shopee.accessToken, tokens.shopee.shopId);
  const p    = new URLSearchParams({
    partner_id:   SHOPEE_PARTNER_ID,
    timestamp:    ts,
    sign,
    access_token: tokens.shopee.accessToken,
    shop_id:      tokens.shopee.shopId,
    ...extra
  });
  return `${SHOPEE_HOST}/api/v2${path}?${p.toString()}`;
}

// ============================================================
// HEALTH CHECK
// ============================================================
app.get('/', (req, res) => {
  res.json({
    status:  'ok',
    service: 'Gestão Marketplace Backend',
    shopee:  tokens.shopee.accessToken ? 'conectado ✅' : 'desconectado',
    ml:      tokens.ml.accessToken     ? 'conectado ✅' : 'desconectado',
    hora:    new Date().toLocaleString('pt-BR')
  });
});

// ============================================================
// SHOPEE — AUTH
// ============================================================
app.get('/shopee/auth', (req, res) => {
  const ts   = Math.floor(Date.now() / 1000);
  const path = '/api/v2/shop/auth_partner';
  const sign = shopeeSign(path, ts, '', '');
  const url  = `${SHOPEE_HOST}${path}?partner_id=${SHOPEE_PARTNER_ID}&timestamp=${ts}&sign=${sign}&redirect=${encodeURIComponent(SHOPEE_REDIRECT)}`;
  res.redirect(url);
});

app.get('/shopee/callback', async (req, res) => {
  const { code, shop_id } = req.query;
  if (!code || !shop_id) return res.status(400).send('Parâmetros inválidos');
  const ts   = Math.floor(Date.now() / 1000);
  const path = '/api/v2/auth/token/get';
  const sign = shopeeSign(path, ts, '', '');
  const url  = `${SHOPEE_HOST}${path}?partner_id=${SHOPEE_PARTNER_ID}&timestamp=${ts}&sign=${sign}`;
  try {
    const r    = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, shop_id: parseInt(shop_id), partner_id: parseInt(SHOPEE_PARTNER_ID) }) });
    const data = await r.json();
    if (data.access_token) {
      tokens.shopee.accessToken  = data.access_token;
      tokens.shopee.refreshToken = data.refresh_token;
      tokens.shopee.shopId       = shop_id;
      tokens.shopee.expiresAt    = Date.now() + data.expire_in * 1000;
      console.log('✅ Shopee conectada! Shop ID:', shop_id);
      res.send('<h2>✅ Shopee conectada!</h2><p>Feche esta aba e volte ao sistema.</p><script>setTimeout(()=>window.close(),2000)</script>');
    } else {
      res.status(400).json({ erro: 'Token inválido', detalhe: data });
    }
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

app.get('/shopee/status', (req, res) => {
  res.json({ conectado: !!tokens.shopee.accessToken, shopId: tokens.shopee.shopId, expira: tokens.shopee.expiresAt ? new Date(tokens.shopee.expiresAt).toLocaleString('pt-BR') : null });
});

async function renovarShopee() {
  if (!tokens.shopee.refreshToken) return;
  const ts = Math.floor(Date.now() / 1000), path = '/api/v2/auth/access_token/get';
  const sign = shopeeSign(path, ts, '', '');
  const r = await fetch(`${SHOPEE_HOST}${path}?partner_id=${SHOPEE_PARTNER_ID}&timestamp=${ts}&sign=${sign}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: tokens.shopee.refreshToken, shop_id: parseInt(tokens.shopee.shopId), partner_id: parseInt(SHOPEE_PARTNER_ID) }) });
  const d = await r.json();
  if (d.access_token) { tokens.shopee.accessToken = d.access_token; tokens.shopee.refreshToken = d.refresh_token; tokens.shopee.expiresAt = Date.now() + d.expire_in * 1000; console.log('🔄 Token Shopee renovado'); }
}
setInterval(renovarShopee, 3.5 * 3600 * 1000);

// ============================================================
// SHOPEE — PEDIDOS, MENSAGENS, AVALIAÇÕES
// ============================================================
app.get('/shopee/pedidos', async (req, res) => {
  if (!tokens.shopee.accessToken) return res.status(401).json({ erro: 'Shopee não conectada. Acesse /shopee/auth' });
  try {
    const url = shopeeUrl('/order/get_order_list', { order_status: 'READY_TO_SHIP', time_range_field: 'create_time', time_from: Math.floor(Date.now()/1000) - 30*24*3600, time_to: Math.floor(Date.now()/1000), page_size: 50 });
    const r = await fetch(url);
    res.json(await r.json());
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

app.post('/shopee/pedidos/enviar', async (req, res) => {
  if (!tokens.shopee.accessToken) return res.status(401).json({ erro: 'Shopee não conectada' });
  const { order_sn, tracking_no } = req.body;
  if (!order_sn || !tracking_no) return res.status(400).json({ erro: 'order_sn e tracking_no obrigatórios' });
  try {
    const url = shopeeUrl('/logistics/ship_order', {});
    const r   = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ order_sn, pickup: { tracking_no } }) });
    res.json(await r.json());
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

app.get('/shopee/mensagens', async (req, res) => {
  if (!tokens.shopee.accessToken) return res.status(401).json({ erro: 'Shopee não conectada' });
  try {
    const url = shopeeUrl('/sellerchat/get_conversation_list', { page_size: 25, filter: 'unread' });
    const r   = await fetch(url);
    res.json(await r.json());
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

app.post('/shopee/mensagens/enviar', async (req, res) => {
  if (!tokens.shopee.accessToken) return res.status(401).json({ erro: 'Shopee não conectada' });
  const { to_id, content } = req.body;
  if (!to_id || !content) return res.status(400).json({ erro: 'to_id e content obrigatórios' });
  try {
    const url = shopeeUrl('/sellerchat/send_message', {});
    const r   = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to_id, content: { message_type: 'text', text: content } }) });
    res.json(await r.json());
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

app.get('/shopee/avaliacoes', async (req, res) => {
  if (!tokens.shopee.accessToken) return res.status(401).json({ erro: 'Shopee não conectada' });
  try {
    const url = shopeeUrl('/product/get_comment', { page_no: 0, page_size: 50 });
    const r   = await fetch(url);
    res.json(await r.json());
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// ============================================================
// MERCADO LIVRE — AUTH
// ============================================================
app.get('/ml/auth', (req, res) => {
  const url = `https://auth.mercadolivre.com.br/authorization?response_type=code&client_id=${ML_APP_ID}&redirect_uri=${encodeURIComponent(ML_REDIRECT)}`;
  res.redirect(url);
});

app.get('/ml/callback', async (req, res) => {
  const { code } = req.query;
  if (!code) return res.status(400).send('Código não recebido');
  try {
    const r    = await fetch('https://api.mercadolibre.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id: ML_APP_ID, client_secret: ML_SECRET, code, redirect_uri: ML_REDIRECT }) });
    const data = await r.json();
    if (data.access_token) {
      tokens.ml.accessToken  = data.access_token;
      tokens.ml.refreshToken = data.refresh_token;
      tokens.ml.userId       = String(data.user_id);
      tokens.ml.expiresAt    = Date.now() + data.expires_in * 1000;
      console.log('✅ ML conectado! User ID:', data.user_id);
      res.send('<h2>✅ Mercado Livre conectado!</h2><p>Feche esta aba e volte ao sistema.</p><script>setTimeout(()=>window.close(),2000)</script>');
    } else {
      res.status(400).json({ erro: 'Token inválido', detalhe: data });
    }
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

app.get('/ml/status', (req, res) => {
  res.json({ conectado: !!tokens.ml.accessToken, userId: tokens.ml.userId, expira: tokens.ml.expiresAt ? new Date(tokens.ml.expiresAt).toLocaleString('pt-BR') : null });
});

async function renovarML() {
  if (!tokens.ml.refreshToken) return;
  const r = await fetch('https://api.mercadolibre.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: ML_APP_ID, client_secret: ML_SECRET, refresh_token: tokens.ml.refreshToken }) });
  const d = await r.json();
  if (d.access_token) { tokens.ml.accessToken = d.access_token; tokens.ml.refreshToken = d.refresh_token; tokens.ml.expiresAt = Date.now() + d.expires_in * 1000; console.log('🔄 Token ML renovado'); }
}
setInterval(renovarML, 5.5 * 3600 * 1000);

// ============================================================
// MERCADO LIVRE — PEDIDOS, PERGUNTAS, MENSAGENS
// ============================================================
const mlH = () => ({ 'Authorization': `Bearer ${tokens.ml.accessToken}` });

app.get('/ml/pedidos', async (req, res) => {
  if (!tokens.ml.accessToken) return res.status(401).json({ erro: 'ML não conectado. Acesse /ml/auth' });
  try {
    const r = await fetch(`https://api.mercadolibre.com/orders/search?seller=${tokens.ml.userId}&order.status=paid&limit=50&sort=date_desc`, { headers: mlH() });
    res.json(await r.json());
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

app.post('/ml/pedidos/enviar', async (req, res) => {
  if (!tokens.ml.accessToken) return res.status(401).json({ erro: 'ML não conectado' });
  const { shipment_id, tracking_number, comment } = req.body;
  if (!shipment_id) return res.status(400).json({ erro: 'shipment_id obrigatório' });
  try {
    const r = await fetch(`https://api.mercadolibre.com/shipments/${shipment_id}/seller_notifications`, { method: 'POST', headers: { ...mlH(), 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'shipped', substatus: 'null', tracking_number: tracking_number || '', payload: { comment: comment || 'Enviado', date: new Date().toISOString() } }) });
    res.json(await r.json());
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

app.get('/ml/perguntas', async (req, res) => {
  if (!tokens.ml.accessToken) return res.status(401).json({ erro: 'ML não conectado' });
  try {
    const r = await fetch(`https://api.mercadolibre.com/questions/search?seller_id=${tokens.ml.userId}&status=unanswered&limit=50&api_version=4`, { headers: mlH() });
    res.json(await r.json());
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

app.post('/ml/perguntas/responder', async (req, res) => {
  if (!tokens.ml.accessToken) return res.status(401).json({ erro: 'ML não conectado' });
  const { question_id, text } = req.body;
  if (!question_id || !text) return res.status(400).json({ erro: 'question_id e text obrigatórios' });
  try {
    const r = await fetch('https://api.mercadolibre.com/answers', { method: 'POST', headers: { ...mlH(), 'Content-Type': 'application/json' }, body: JSON.stringify({ question_id, text }) });
    res.json(await r.json());
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

app.get('/ml/mensagens', async (req, res) => {
  if (!tokens.ml.accessToken) return res.status(401).json({ erro: 'ML não conectado' });
  try {
    const r = await fetch(`https://api.mercadolibre.com/messages/unread?seller_id=${tokens.ml.userId}&limit=50`, { headers: mlH() });
    res.json(await r.json());
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

app.post('/ml/mensagens/enviar', async (req, res) => {
  if (!tokens.ml.accessToken) return res.status(401).json({ erro: 'ML não conectado' });
  const { pack_id, text } = req.body;
  if (!pack_id || !text) return res.status(400).json({ erro: 'pack_id e text obrigatórios' });
  try {
    const r = await fetch(`https://api.mercadolibre.com/messages/packs/${pack_id}/sellers/${tokens.ml.userId}`, { method: 'POST', headers: { ...mlH(), 'Content-Type': 'application/json' }, body: JSON.stringify({ text, attachments: [] }) });
    res.json(await r.json());
  } catch(e) { res.status(500).json({ erro: e.message }); }
});

// ============================================================
// START
// ============================================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n🚀 Gestão Marketplace Backend rodando na porta ${PORT}`);
  console.log(`📦 Shopee: ${SHOPEE_PARTNER_ID ? '✅ configurado' : '⚠️  falta SHOPEE_PARTNER_ID'}`);
  console.log(`🛒 ML:     ${ML_APP_ID         ? '✅ configurado' : '⚠️  falta ML_APP_ID'}`);
  console.log(`🔗 Acesse: http://localhost:${PORT}/\n`);
});
