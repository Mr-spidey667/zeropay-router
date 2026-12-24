import fs from 'node:fs';
import path from 'node:path';

const CATALOG_PATH = path.resolve('catalog.json');
const TIMEOUT_MS = 10_000;

async function checkRoute(route) {
  const apiKey = process.env[route.env_key] || '';
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const url = `${route.base_url.replace(/\/$/, '')}/models`;
  const start = Date.now();

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const latency_ms = Date.now() - start;

    // 200 = healthy; 401/403 without a key still confirms the endpoint is live
    const reachable = res.status < 500 && res.status !== 404;
    const status = res.ok
      ? 'healthy'
      : !apiKey && (res.status === 401 || res.status === 403)
        ? 'reachable'
        : `http_${res.status}`;

    return {
      status,
      reachable,
      latency_ms,
      last_checked: new Date().toISOString()
    };
  } catch (err) {
    return {
      status: err.name === 'TimeoutError' ? 'timeout' : 'unreachable',
      reachable: false,
      latency_ms: Date.now() - start,
      last_checked: new Date().toISOString()
    };
  }
}

async function main() {
  const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
  const results = await Promise.all(catalog.routes.map(checkRoute));

  let healthyCount = 0;
  let reachableCount = 0;

  catalog.routes = catalog.routes.map((route, i) => {
    const check = results[i];
    if (check.status === 'healthy') healthyCount++;
    if (check.reachable) reachableCount++;
    return {
      ...route,
      health: {
        status: check.status,
        latency_ms: check.latency_ms,
        last_checked: check.last_checked
      }
    };
  });

  // Sort reachable/healthy routes ahead of unreachable ones, then by latency
  catalog.routes.sort((a, b) => {
    const rank = (s) => (s === 'healthy' ? 0 : s === 'reachable' ? 1 : 2);
    const diff = rank(a.health.status) - rank(b.health.status);
    if (diff !== 0) return diff;
    return a.health.latency_ms - b.health.latency_ms;
  });

  catalog.updated_at = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(CATALOG_PATH, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');

  console.log(
    `Checked ${catalog.routes.length} routes: ${healthyCount} healthy, ${reachableCount} reachable.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
