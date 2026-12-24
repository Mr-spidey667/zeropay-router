import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 3001);
const ROUTER_TOKEN = process.env.ROUTER_TOKEN || '';
const CATALOG_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'catalog.json');

const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));

// Runtime state per route ID
const state = new Map();
for (const r of catalog.routes) {
  state.set(r.id, {
    hits: 0,
    errors: 0,
    cooldownUntil: 0,
    consecutiveFails: 0,
    minuteWindow: [],
    dayCount: 0,
    dayStart: Date.now()
  });
}

function isAuthorized(req) {
  if (!ROUTER_TOKEN) return true;
  const auth = req.headers.authorization || '';
  const xApiKey = req.headers['x-api-key'] || '';
  return auth === `Bearer ${ROUTER_TOKEN}` || xApiKey === ROUTER_TOKEN;
}

function pruneCounters(st) {
  const now = Date.now();
  st.minuteWindow = st.minuteWindow.filter((t) => now - t < 60_000);
  if (now - st.dayStart > 86_400_000) {
    st.dayStart = now;
    st.dayCount = 0;
  }
}

function pickCandidates(requestedModel) {
  const now = Date.now();
  return catalog.routes
    .filter((r) => {
      if (!process.env[r.env_key]) return false;
      const st = state.get(r.id);
      pruneCounters(st);
      if (st.cooldownUntil > now) return false;
      if (r.rpm && st.minuteWindow.length >= r.rpm) return false;
      if (r.rpd && st.dayCount >= r.rpd) return false;
      return true;
    })
    .sort((a, b) => {
      if (requestedModel === 'auto:fast') {
        return (a.tier === 'fast' ? -1 : 1) - (b.tier === 'fast' ? -1 : 1);
      }
      if (requestedModel === 'auto:smart') {
        return (a.tier === 'smart' ? -1 : 1) - (b.tier === 'smart' ? -1 : 1);
      }
      return 0;
    });
}

function recordCooldown(route, status, retryAfterHeader) {
  const st = state.get(route.id);
  st.errors++;
  st.consecutiveFails++;
  const retrySec = Number(retryAfterHeader);
  const backoffMs = Number.isFinite(retrySec) && retrySec > 0
    ? retrySec * 1000
    : Math.min(15_000 * 2 ** (st.consecutiveFails - 1), 3_600_000);
  st.cooldownUntil = Date.now() + (status === 429 ? backoffMs : Math.min(backoffMs, 120_000));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

async function routeOpenAIChat(body) {
  const candidates = pickCandidates(body.model || 'auto');
  if (!candidates.length) {
    return { status: 503, error: 'All configured free providers are exhausted or cooling down.' };
  }

  let lastError = null;
  for (const route of candidates) {
    const st = state.get(route.id);
    const payload = { ...body, model: route.model };
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env[route.env_key]}`
    };

    try {
      const upstream = await fetch(`${route.base_url}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });

      if (upstream.status === 429 || upstream.status >= 500) {
        recordCooldown(route, upstream.status, upstream.headers.get('retry-after'));
        lastError = `${route.provider}/${route.model} returned ${upstream.status}`;
        continue;
      }

      st.hits++;
      st.consecutiveFails = 0;
      st.minuteWindow.push(Date.now());
      st.dayCount++;
      return { status: upstream.status, upstream, route };
    } catch (err) {
      recordCooldown(route, 502, null);
      lastError = `${route.provider}/${route.model} network error: ${err.message}`;
    }
  }

  return { status: 503, error: `All routes failed. Last error: ${lastError}` };
}

function anthropicToOpenAI(body) {
  const messages = [];
  if (body.system) {
    messages.push({ role: 'system', content: typeof body.system === 'string' ? body.system : JSON.stringify(body.system) });
  }
  for (const m of body.messages || []) {
    const content = Array.isArray(m.content)
      ? m.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')
      : m.content;
    messages.push({ role: m.role, content });
  }
  return {
    model: 'auto:smart',
    messages,
    max_tokens: body.max_tokens || 1024,
    temperature: body.temperature,
    stream: false
  };
}

function openAIToAnthropic(json, route) {
  const text = json.choices?.[0]?.message?.content || '';
  return {
    id: json.id || `msg_${Date.now()}`,
    type: 'message',
    role: 'assistant',
    model: `${route.provider}/${route.model}`,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    usage: {
      input_tokens: json.usage?.prompt_tokens || 0,
      output_tokens: json.usage?.completion_tokens || 0
    }
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, uptime: process.uptime() }));
  }

  if (!isAuthorized(req)) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'Unauthorized' }));
  }

  if (url.pathname === '/stats') {
    const stats = catalog.routes.map((r) => ({
      id: r.id,
      provider: r.provider,
      model: r.model,
      configured: Boolean(process.env[r.env_key]),
      ...state.get(r.id)
    }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ updated_at: catalog.updated_at, stats }, null, 2));
  }

  if (url.pathname === '/v1/models' && req.method === 'GET') {
    const data = [
      { id: 'auto', object: 'model', owned_by: 'zeropay-router' },
      { id: 'auto:fast', object: 'model', owned_by: 'zeropay-router' },
      { id: 'auto:smart', object: 'model', owned_by: 'zeropay-router' },
      ...catalog.routes
        .filter((r) => Boolean(process.env[r.env_key]))
        .map((r) => ({ id: r.id, object: 'model', owned_by: r.provider }))
    ];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ object: 'list', data }));
  }

  if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
    const body = await readBody(req).catch(() => null);
    if (!body) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Invalid JSON body' }));
    }

    const result = await routeOpenAIChat(body);
    if (!result.upstream) {
      res.writeHead(result.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: result.error } }));
    }

    const contentType = result.upstream.headers.get('content-type') || 'application/json';
    res.writeHead(result.status, {
      'Content-Type': contentType,
      'X-Routed-Via': `${result.route.provider}/${result.route.model}`
    });

    if (result.upstream.body) {
      for await (const chunk of result.upstream.body) {
        res.write(chunk);
      }
    }
    return res.end();
  }

  if (url.pathname === '/v1/messages' && req.method === 'POST') {
    const body = await readBody(req).catch(() => null);
    if (!body) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Invalid JSON body' }));
    }

    const result = await routeOpenAIChat(anthropicToOpenAI(body));
    if (!result.upstream) {
      res.writeHead(result.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error', error: { message: result.error } }));
    }

    const json = await result.upstream.json();
    res.writeHead(result.status, {
      'Content-Type': 'application/json',
      'X-Routed-Via': `${result.route.provider}/${result.route.model}`
    });
    return res.end(JSON.stringify(openAIToAnthropic(json, result.route)));
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`ZeroPay Router running on http://127.0.0.1:${PORT}`);
});
