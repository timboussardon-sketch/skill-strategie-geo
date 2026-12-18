// Modèle demandé au fournisseur. Les paramètres sont fournis par le lanceur.
export const ENGINE_MODELS = {
  perplexity: ['PPLX_MODEL', 'sonar'], openai: ['OPENAI_MODEL', 'gpt-4.1'],
  gemini: ['GEMINI_MODEL', 'gemini-flash-latest'], claude: ['CLAUDE_MODEL', 'claude-sonnet-5-5'],
}
export function requestedModel(env, engine) {
  const [key, fallback] = ENGINE_MODELS[engine]
  return env[key] || fallback
}

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase() } catch { return '' }
}

export async function askPerplexity(env, q) {
  const r = await fetch('https://api.perplexity.ai/chat/completions', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90000),
    headers: { Authorization: `Bearer ${env.PERPLEXITY_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: requestedModel(env, 'perplexity'),
      messages: [{ role: 'user', content: q }],
      web_search_options: { user_location: { country: 'FR' } },
    }),
  })
  if (!r.ok) throw new Error(`perplexity ${r.status}`)
  const data = await r.json()
  const text = data.choices?.[0]?.message?.content || ''
  const sources = (data.citations || []).map((url) => ({ url }))
  const citations = sources.map((s, i) => {
    const idx = text.indexOf(`[${i + 1}]`)
    return { domain: hostOf(s.url), url: s.url, firstIndex: idx >= 0 ? idx : null }
  })
  // La recherche fait partie du modèle Sonar : toujours exécutée, pas optionnelle.
  // usage : l'objet du fournisseur tel quel (jetons, et son propre coût quand il le donne).
  return { text, citations, model: data.model, searchInvoked: true, finishReason: data.choices?.[0]?.finish_reason ?? null, usage: data.usage ?? null, searches: null }
}

export async function askOpenAI(env, q) {
  const r = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90000),
    headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: requestedModel(env, 'openai'),
      tools: [{ type: 'web_search', user_location: { type: 'approximate', country: 'FR' } }],
      input: q,
    }),
  })
  if (!r.ok) throw new Error(`openai ${r.status}`)
  const data = await r.json()
  const msg = (data.output || []).find((o) => o.type === 'message')
  const part = msg?.content?.find((c) => c.type === 'output_text')
  const text = part?.text || ''
  const citations = (part?.annotations || [])
    .filter((a) => a.type === 'url_citation')
    .map((a) => ({ domain: hostOf(a.url), url: a.url, firstIndex: a.start_index ?? null }))
  // tool_choice "auto" : le modèle décide d'appeler la recherche ou pas. Sa présence dans
  // output (même sans annotation ensuite) prouve qu'elle a été exécutée, pas seulement proposée.
  const searchInvoked = (data.output || []).some((o) => o.type === 'web_search_call')
  const searches = (data.output || []).filter((o) => o.type === 'web_search_call').length
  return { text, citations, model: data.model, searchInvoked, finishReason: msg?.status ?? data.status ?? null, usage: data.usage ?? null, searches }
}

// Seul le relais Google reçoit une requête HEAD sans identifiant. La destination
// indiquée par Location suffit pour identifier le domaine cité.
async function geminiSource(uri) {
  try {
    let url = new URL(uri)
    for (let hop = 0; hop < 5; hop++) {
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null
      if (url.hostname !== 'vertexaisearch.cloud.google.com') return url.href
      if (url.origin !== 'https://vertexaisearch.cloud.google.com') return null
      const r = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) })
      const location = r.headers.get('location')
      if (r.status < 300 || r.status >= 400 || !location) return null
      url = new URL(location, url)
    }
  } catch { /* Une source non résolue reste indéterminée. */ }
  return null
}

export async function askGemini(env, q) {
  const model = requestedModel(env, 'gemini')
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90000),
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    // maxOutputTokens = plafond de sécurité. 1600 suffisait le 2026-07-04 (max naturel ~1440),
    // mais le 2026-10-26 gemini-flash-latest réfléchit avant de répondre et ces tokens de
    // réflexion (~800-1000) comptent dans le plafond : à 1600 la réponse sortait tronquée
    // (finishReason MAX_TOKENS), mentions de fin de réponse perdues. 8192 laisse finir.
    body: JSON.stringify({ contents: [{ parts: [{ text: q }] }], tools: [{ google_search: {} }], generationConfig: { maxOutputTokens: Number(env.GEMINI_MAX_TOKENS) || 8192 } }),
  })
  if (!r.ok) throw new Error(`gemini ${r.status}`)
  const data = await r.json()
  const cand = data.candidates?.[0]
  const text = cand?.content?.parts?.map((p) => p.text).join('') || ''
  const meta = cand?.groundingMetadata || {}
  const chunks = meta.groundingChunks || []
  const supports = meta.groundingSupports || []
  const citations = []
  for (let i = 0; i < chunks.length; i++) {
    const web = chunks[i].web || {}
    const finalUrl = await geminiSource(web.uri)
    const domain = finalUrl ? hostOf(finalUrl) : null
    const firsts = supports.filter((s) => (s.groundingChunkIndices || []).includes(i)).map((s) => s.segment?.startIndex ?? 0)
    // Note : ces positions sont documentées par Google en octets, relatives à la partie de
    // réponse (partIndex) — pas des index JavaScript de chaîne. Utilisées ici seulement pour
    // trier les citations entre elles (ordre croissant), jamais pour découper le texte : la
    // comparaison reste valide même si la valeur ne correspond pas à text.indexOf().
    citations.push({ domain, url: finalUrl || web.uri, firstIndex: firsts.length ? Math.min(...firsts) : null, unresolved: !finalUrl })
  }
  // webSearchQueries liste les requêtes réellement envoyées à Google Search : une recherche
  // peut avoir eu lieu sans ramener de chunk utile, l'absence de citation n'est pas l'absence
  // de recherche.
  const searchInvoked = Boolean(meta.webSearchQueries?.length || chunks.length)
  return { text, citations, model: data.modelVersion || model, searchInvoked, finishReason: cand?.finishReason ?? null, usage: data.usageMetadata ?? null, searches: meta.webSearchQueries?.length ?? 0 }
}

export async function askClaude(env, q) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90000),
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: requestedModel(env, 'claude'),
      max_tokens: 1600,
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5, user_location: { type: 'approximate', country: 'FR' } }],
      messages: [{ role: 'user', content: q }],
    }),
  })
  if (!r.ok) throw new Error(`claude ${r.status}`)
  const data = await r.json()
  // Les citations sont attachées aux blocs text (web_search_result_location) : firstIndex =
  // position du bloc cité dans le texte concaténé.
  let text = ''
  const citations = []
  for (const b of data.content || []) {
    if (b.type !== 'text') continue
    for (const c of b.citations || []) {
      if (c.type === 'web_search_result_location' && c.url) citations.push({ domain: hostOf(c.url), url: c.url, firstIndex: text.length })
    }
    text += b.text
  }
  const searchInvoked = (data.content || []).some((b) => b.type === 'server_tool_use' && b.name === 'web_search')
  return { text, citations, model: data.model, searchInvoked, finishReason: data.stop_reason ?? null, usage: data.usage ?? null, searches: data.usage?.server_tool_use?.web_search_requests ?? null }
}

export const ENGINES = { perplexity: askPerplexity, openai: askOpenAI, gemini: askGemini, claude: askClaude }
export const ENGINE_KEYS = { perplexity: 'PERPLEXITY_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', claude: 'ANTHROPIC_API_KEY' }
