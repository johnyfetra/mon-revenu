import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRpc } from './mcp.js';

const opts = {
  info: { name: 'test', version: '1' }, instructions: 'x',
  tools: {
    hello: { description: 'dit bonjour', inputSchema: { type: 'object' }, run: async (a) => ({ msg: `bonjour ${a.nom}` }) },
    list: { description: 'liste', inputSchema: { type: 'object' }, run: async () => [1, 2] },
    boom: { description: 'erreur', inputSchema: { type: 'object' }, run: async () => { throw new Error('mauvais mois'); } },
  },
};
const rpc = (method, params, id = 1) => handleRpc({ jsonrpc: '2.0', id, method, params }, opts);

test('mcp: initialize négocie la version et annonce les outils', async () => {
  const r = await rpc('initialize', { protocolVersion: '2025-03-26' });
  assert.equal(r.result.protocolVersion, '2025-03-26');
  assert.ok(r.result.capabilities.tools);
  assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-06-18');
});

test('mcp: notification sans réponse, méthode inconnue = erreur', async () => {
  assert.equal(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, opts), null);
  assert.equal((await rpc('nope')).error.code, -32601);
  assert.equal((await handleRpc({ foo: 1 }, opts)).error.code, -32600);
});

test('mcp: tools/list et tools/call', async () => {
  const l = await rpc('tools/list');
  assert.deepEqual(l.result.tools.map((t) => t.name), ['hello', 'list', 'boom']);
  assert.equal(l.result.tools[0].annotations.readOnlyHint, true);
  const c = await rpc('tools/call', { name: 'hello', arguments: { nom: 'Johny' } });
  assert.deepEqual(c.result.structuredContent, { msg: 'bonjour Johny' });
  assert.deepEqual((await rpc('tools/call', { name: 'list' })).result.structuredContent, { items: [1, 2] }); // liste enveloppée
  const e = await rpc('tools/call', { name: 'boom' });
  assert.equal(e.result.isError, true); // erreur d'outil = résultat, pas erreur de protocole
  assert.match(e.result.content[0].text, /mauvais mois/);
  assert.equal((await rpc('tools/call', { name: 'inconnu' })).error.code, -32602);
});
