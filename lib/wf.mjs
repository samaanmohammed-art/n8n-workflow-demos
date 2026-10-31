// Tiny helpers to generate n8n workflow JSON. Plain data, no n8n imports.
import { createHash } from 'node:crypto';

export function node(name, type, typeVersion, parameters, position, extra = {}) {
  return { parameters, id: `${name}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, type: `n8n-nodes-base.${type}`, typeVersion, position, ...extra };
}

// A webhook node must carry a webhookId: without one n8n publishes it at /webhook/<workflowId>/<node name>/<path>,
// with one it is published at /webhook/<path>. The id is derived from the path so builds are reproducible.
function stableUuid(seed) {
  const h = createHash('sha1').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function webhook(name, path, method, position, responseMode = 'responseNode') {
  return node(name, 'webhook', 2, { httpMethod: method, path, responseMode, options: {} }, position, { webhookId: stableUuid(`${path}:${method}:${name}`) });
}

export function code(name, jsCode, position, extra = {}) {
  return node(name, 'code', 2, { jsCode }, position, extra);
}

export function respond(name, bodyExpr, position, code = 200) {
  return node(name, 'respondToWebhook', 1.1, { respondWith: 'json', responseBody: bodyExpr, options: { responseCode: code } }, position);
}

export function sticky(name, content, position, width = 360, height = 160) {
  return node(name, 'stickyNote', 1, { content, width, height }, position);
}

// connections: list of [from, to] or [from, to, outputIndex]
export function connections(pairs) {
  const c = {};
  for (const [from, to, out = 0] of pairs) {
    c[from] = c[from] || { main: [] };
    while (c[from].main.length <= out) c[from].main.push([]);
    c[from].main[out].push({ node: to, type: 'main', index: 0 });
  }
  return c;
}

export function workflow(id, name, nodes, conns, settings = {}) {
  return { id, name, nodes, connections: conns, active: false, settings: { executionOrder: 'v1', ...settings }, pinData: {}, tags: [], meta: { templateCredsSetupCompleted: true } };
}
