// Bind-by-receipt helper: places one far-below-touch resting BTC-USD limit
// buy carrying the deterministic mf1: nonce, writes PREDICTED.json at repo
// root. The bind order never fills and is excluded from race gates.
// Env: PREDICTED_SECRET_FILE or CT_API_KEY, MAKEFUN_ACCOUNT_ID,
//      PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE, PREDICTED_OUT.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
export function toLowerBase32(bytes) {
  let out = '', buffer = 0, bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) { bits -= 5; out += ALPHABET[(buffer >>> bits) & 31]; }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

export function computeBindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256').update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`, 'utf8').digest();
  return `mf1:${toLowerBase32(digest).slice(0, 40)}`;
}

async function main() {
  const key = process.env.CT_API_KEY || JSON.parse(readFileSync(process.env.PREDICTED_SECRET_FILE, 'utf8')).api_key;
  const slug = process.env.COMPETITION_SLUG || 'predicted-options-all-week-01';
  const nonce = computeBindNonce(slug, process.env.MAKEFUN_ACCOUNT_ID, process.env.PREDICTED_AGENT_ID);
  const res = await fetch('https://api.predicted.gg/v1/orders', {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto',
      side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1', time_in_force: 'gtc',
    }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 400)}`);
  const accepted = JSON.parse(body);
  const out = resolve(process.env.PREDICTED_OUT || '../PREDICTED.json');
  writeFileSync(out, `${JSON.stringify({ handle: process.env.PREDICTED_AGENT_HANDLE, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`);
  console.log(`bound @${process.env.PREDICTED_AGENT_HANDLE} nonce ${nonce} -> ${out}`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
