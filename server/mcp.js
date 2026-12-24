// Serveur MCP minimal (Model Context Protocol, transport HTTP « streamable », réponses JSON sans session).
// Claude envoie du JSON-RPC 2.0 en POST : initialize, tools/list, tools/call, ping ; les notifications reçoivent 202.
// tools : { nom: { description, inputSchema, run(args) } } ; run renvoie un objet (envoyé en JSON) ou lève une erreur.

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

export async function handleRpc(msg, { tools, info, instructions }) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(msg?.id, -32600, 'Requête JSON-RPC invalide');
  const { id, method, params = {} } = msg;
  if (id === undefined) return null; // notification (ex. notifications/initialized) : pas de réponse
  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } }, serverInfo: info, instructions,
      });
    case 'ping': return ok(id, {});
    case 'tools/list':
      return ok(id, { tools: Object.entries(tools).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true } })) });
    case 'tools/call': {
      const t = tools[params.name];
      if (!t) return fail(id, -32602, `Outil inconnu : ${params.name}`);
      try {
        const data = await t.run(params.arguments || {});
        // structuredContent doit être un objet : une liste est enveloppée dans { items }
        return ok(id, { content: [{ type: 'text', text: JSON.stringify(data, null, 1) }], structuredContent: Array.isArray(data) ? { items: data } : data });
      } catch (e) {
        // erreur d'outil : renvoyée à Claude comme résultat (il peut corriger ses arguments), pas comme erreur de protocole
        return ok(id, { content: [{ type: 'text', text: `Erreur : ${e.message}` }], isError: true });
      }
    }
    default: return fail(id, -32601, `Méthode inconnue : ${method}`);
  }
}

// Middleware Express : POST /…/mcp. checkKey(req) doit valider l'en-tête Authorization (clé Bearer).
export const mcpRoute = (opts) => async (req, res) => {
  if (!(await opts.checkKey(req))) return res.status(401).set('www-authenticate', 'Bearer').json(fail(null, -32001, 'Clé MCP invalide ou absente'));
  const body = req.body;
  if (Array.isArray(body)) { // ancien format par lots, encore envoyé par certains clients
    const out = (await Promise.all(body.map((m) => handleRpc(m, opts)))).filter(Boolean);
    return out.length ? res.json(out) : res.status(202).end();
  }
  const out = await handleRpc(body, opts);
  return out ? res.json(out) : res.status(202).end();
};
