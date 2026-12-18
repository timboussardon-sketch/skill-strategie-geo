// Node 22+. La préparation et la synthèse restent entièrement locales.
import { readFile, open } from 'node:fs/promises'
import { ENGINES, ENGINE_KEYS, ENGINE_MODELS } from './engines.mjs'
import { rankCitations, evaluatePresence, evaluateMention } from './analyze.mjs'

function strings(values) {
  return Array.isArray(values) && values.length > 0 &&
    values.every(v => typeof v === 'string' && v.trim() === v && v.length > 0) &&
    new Set(values).size === values.length
}

function validate(c) {
  if (!c || !strings(c.questions) || !strings(c.nameVariants) || !strings(c.targets) ||
      !c.targets.every(d => /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(d))) {
    throw Error('Vérifier questions, nameVariants et targets (domaines en minuscules).')
  }
  if (!Number.isSafeInteger(c.runs) || c.runs < 1 || !c.models ||
      !Object.keys(c.models).length || !Object.entries(c.models).every(([k, v]) =>
        Object.hasOwn(ENGINES, k) && typeof v === 'string' && v.trim())) {
    throw Error('Vérifier runs et models dans le fichier de configuration.')
  }
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) }
  catch { throw Error('Fichier JSON absent ou illisible.') }
}

function report(rows) {
  const groups = new Map()
  for (const r of rows) {
    const key = JSON.stringify([r.question, r.engine, r.modelRequested])
    if (!groups.has(key)) groups.set(key, { question: r.question, moteur: r.engine,
      modele: r.modelRequested, essais: 0, erreurs: 0, mentions: 0, mentionsEvaluables: 0,
      citations: 0, citationsEvaluables: 0 })
    const g = groups.get(key)
    g.essais++
    if (r.error) { g.erreurs++; continue }
    if (typeof r.mentioned === 'boolean') { g.mentionsEvaluables++; if (r.mentioned) g.mentions++ }
    if (typeof r.cited === 'boolean') { g.citationsEvaluables++; if (r.cited) g.citations++ }
  }
  return [...groups.values()]
}

async function main() {
  const [command, file, out, confirm, ...extra] = process.argv.slice(2)
  if (!['plan', 'collecte', 'rapport'].includes(command) || !file || extra.length ||
      (command === 'collecte' ? !out || !confirm : out !== undefined)) {
    throw Error('Usage : plan config.json | collecte config.json sortie.jsonl N | rapport sortie.jsonl')
  }
  if (command === 'rapport') {
    const lines = (await readFile(file, 'utf8')).trim()
    if (!lines) throw Error('Aucune observation enregistrée.')
    let rows
    try { rows = lines.split('\n').map(line => JSON.parse(line)) }
    catch { throw Error('Relevé JSONL incomplet ou invalide.') }
    console.log(JSON.stringify(report(rows), null, 2))
    return
  }
  const c = await readJson(file)
  validate(c)
  const engines = Object.keys(c.models)
  const calls = c.questions.length * engines.length * c.runs
  console.log(`${c.questions.length} question(s) × ${engines.length} moteur(s) × ${c.runs} répétition(s) = ${calls} appels API prévus. Montant à vérifier auprès des fournisseurs.`)
  if (command === 'plan') return
  if (confirm !== String(calls)) throw Error('Le nombre confirmé diffère du plan.')
  const credentials = new Map()
  const secrets = []
  for (const engine of engines) {
    const name = ENGINE_KEYS[engine]
    const key = process.env['GEO_CITATIONS_' + name]
    if (!key?.trim()) throw Error('Variable personnelle manquante : GEO_CITATIONS_' + name)
    secrets.push(key)
    credentials.set(engine, { [name]: key, [ENGINE_MODELS[engine][0]]: c.models[engine] })
  }
  const output = await open(out, 'wx', 0o600)
  try {
    for (const question of c.questions) {
      for (const engine of engines) {
        for (let run = 1; run <= c.runs; run++) {
          const row = { date: new Date().toISOString(), question, engine, run, modelRequested: c.models[engine] }
          try {
            const result = await ENGINES[engine](credentials.get(engine), question)
            if (!result.text?.trim()) throw Error('Réponse vide')
            const { ordered, unresolvedCount } = rankCitations(result.citations)
            const presence = evaluatePresence(ordered, c.targets)
            Object.assign(row, { model: result.model, text: result.text, sources: ordered,
              unresolvedCount, cited: presence.cited || (unresolvedCount ? null : false),
              rank: presence.rank, mentioned: evaluateMention(result.text, c.nameVariants).mentioned,
              recommended: null })
          } catch (e) {
            const status = /^(?:openai|gemini|perplexity|claude) (\d{3})$/.exec(e.message)?.[1]
            row.error = status ? 'HTTP ' + status : 'Réponse indisponible'
          }
          const json = JSON.stringify(row, (_, value) => {
            if (typeof value !== 'string') return value
            for (const secret of secrets) value = value.replaceAll(secret, '[masqué]')
            return value
          })
          await output.writeFile(json + '\n')
          if (row.error) throw Error('Collecte interrompue. Les essais effectués sont conservés dans la sortie.')
        }
      }
    }
  } finally { await output.close() }
}

main().catch(e => {
  console.error(e.code === 'EEXIST' ? 'Cette sortie existe déjà.' : e.message)
  process.exitCode = 1
})
