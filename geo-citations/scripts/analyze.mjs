// Analyse déterministe d'une réponse de moteur IA : ordre de citation + détection de
// mention. Aucune interprétation LLM — tout est regex/matching sur des champs structurés
// ou le texte brut renvoyé par l'API.

// citations = [{ domain, url, firstIndex }] ; firstIndex = position de la première ancre
// dans le texte (null = listée en sources mais jamais ancrée dans le corps de la réponse).
// Seules les sources ANCRÉES reçoivent un ordre numérique : une source seulement listée
// en sources, sans passage associé, n'a pas d'ordre défini (rank: null), plutôt qu'un rang
// fabriqué après les sources ancrées. Les entrées sans domaine résolu (ex. Gemini qui n'a
// pas pu résoudre une redirection) ne sont pas ignorées silencieusement : elles sont
// comptées à part (unresolvedCount) pour rester visibles dans le rapport.
export function rankCitations(citations) {
  const withDomain = citations.filter((c) => c.domain)
  const unresolvedCount = citations.length - withDomain.length

  const anchored = withDomain.filter((c) => c.firstIndex != null).sort((a, b) => a.firstIndex - b.firstIndex)
  const unanchored = withDomain.filter((c) => c.firstIndex == null)

  const seen = new Set(); const ordered = []
  let rank = 0
  for (const c of anchored) {
    if (seen.has(c.domain)) continue
    seen.add(c.domain)
    rank += 1
    ordered.push({ ...c, rank, anchored: true })
  }
  for (const c of unanchored) {
    if (seen.has(c.domain)) continue
    seen.add(c.domain)
    ordered.push({ ...c, rank: null, anchored: false })
  }
  return { ordered, unresolvedCount }
}

function matchesTarget(host, targets) {
  return targets.some((t) => host === t || host.endsWith('.' + t))
}

// Présence : le domaine cible apparaît dans les sources citées de la réponse (ancrée ou
// pas — « cited » est la présence large). Le rang peut être null (source listée, jamais
// ancrée dans un passage) : ne pas le confondre avec un rang connu.
export function evaluatePresence(ordered, targets) {
  const hits = ordered.filter((c) => matchesTarget(c.domain, targets))
  if (!hits.length) return { cited: false, rank: null, anchored: false, url: null, citationsCount: 0 }
  const hit = hits[0]
  return { cited: true, rank: hit.rank, anchored: hit.anchored, url: hit.url, citationsCount: hits.length }
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Mention : le nom de la marque est nommé dans le CORPS du texte, pas seulement listé en
// source. Ne dit rien de l'avis porté sur la marque (favorable, neutre, déconseillé) — une
// recherche de texte ne peut pas trancher ça seule. Frontières \p{L}\p{N} (pas \b, qui gère
// mal les caractères accentués).
export function evaluateMention(text, nameVariants) {
  let mentions = 0
  for (const variant of nameVariants) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(variant)}(?![\\p{L}\\p{N}])`, 'giu')
    mentions += (text.match(re) || []).length
  }
  return { mentioned: mentions > 0, mentions }
}
