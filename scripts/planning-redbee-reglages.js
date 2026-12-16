// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: cog;

// ==========================================================================
// Réglages de « Planning RedBee » : identifiants OptiWeb et options.
// À lancer à la main dans l'app Scriptable (première installation,
// changement de mot de passe, ou pour tout effacer).
//
// Sécurité : l'identifiant et le mot de passe sont rangés dans le trousseau
// de l'iPhone (chiffré) et ne sont envoyés qu'au site OptiWeb, en HTTPS.
// Ils ne passent par aucun autre serveur.
// ==========================================================================

const VERSION = "2.0"
const BASE = "https://planning.fr.redbeemedia.com/opti_prod"
const CALENDAR = "Planning RedBee"
const KC = {
  login: "optiweb-redbee-login",
  password: "optiweb-redbee-password",
  options: "optiweb-redbee-options",
  blocked: "optiweb-redbee-blocked",
  last: "optiweb-redbee-last",
  person: "optiweb-redbee-person",
  site: "optiweb-redbee-site",
  names: "optiweb-redbee-names",
  shifts: "optiweb-redbee-shifts",
  quiet: "optiweb-redbee-quiet",
}
const has = k => Keychain.contains(k)
const drop = k => { try { if (has(k)) Keychain.remove(k) } catch (e) {} }

async function tryLogin(login, password) {
  const cookies = {}
  async function call(path, form) {
    const req = new Request(BASE + path)
    // redirections acceptées seulement vers OptiWeb, en HTTPS (cookie et mot de passe ne partent jamais ailleurs)
    req.onRedirect = r => r.url.startsWith(BASE + "/") || r.url.startsWith(BASE + ";") ? r : null
    req.timeoutInterval = 30
    req.headers = { "User-Agent": "Mozilla/5.0 (iPhone) optiweb-sync" }
    const ck = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ")
    if (ck) req.headers.Cookie = ck
    if (form) {
      req.method = "POST"
      req.headers["Content-Type"] = "application/x-www-form-urlencoded;charset=UTF-8"
      req.body = Object.entries(form).map(([k, v]) =>
        `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")
    }
    const txt = await req.loadString()
    for (const c of (req.response && req.response.cookies) || []) cookies[c.name] = c.value
    return txt
  }
  await call("/login")
  const txt = await call("/login?action=loginStd", { login, password })
  try { return JSON.parse(txt).status === "Ok" } catch (e) { return false }
}

async function message(title, text) {
  const a = new Alert(); a.title = title; a.message = text
  a.addAction("OK"); await a.presentAlert()
}

async function choose(title, text, actions, cancel) {
  const a = new Alert(); a.title = title; a.message = text
  actions.forEach(x => a.addAction(x))
  if (cancel) a.addCancelAction(cancel)
  return a.presentAlert()   // index du bouton, -1 = annuler
}

// ---------- étapes ----------

async function askCredentials() {
  let login = has(KC.login) ? Keychain.get(KC.login) : ""
  for (;;) {
    const a = new Alert()
    a.title = "Identifiants OptiWeb"
    a.message = "Les mêmes que sur le site du planning. Ils sont vérifiés auprès d'OptiWeb puis rangés dans le trousseau de cet iPhone : ils ne sont envoyés à personne d'autre."
    a.addTextField("Identifiant", login)
    a.addSecureTextField("Mot de passe", "")
    a.addAction("Vérifier et enregistrer")
    a.addCancelAction("Annuler")
    if (await a.presentAlert() === -1) return false
    login = a.textFieldValue(0).trim()
    const password = a.textFieldValue(1)
    if (!login || !password) { await message("Champ vide", "Indique ton identifiant et ton mot de passe."); continue }
    let ok
    try { ok = await tryLogin(login, password) }
    catch (e) { await message("Site injoignable", "Vérifie ta connexion internet puis réessaie."); return false }
    if (!ok) {
      // Un seul essai par saisie : pas de nouvelles tentatives automatiques
      // (plusieurs échecs d'affilée peuvent bloquer le compte OptiWeb).
      const r = await choose("Connexion refusée", "Identifiant ou mot de passe incorrect. Rien n'a été enregistré.", ["Réessayer"], "Abandonner")
      if (r === -1) return false
      continue
    }
    Keychain.set(KC.login, login)
    Keychain.set(KC.password, password)
    drop(KC.blocked); drop(KC.person); drop(KC.last)
    return true
  }
}

function loadOptions() {
  try { if (has(KC.options)) return JSON.parse(Keychain.get(KC.options)) } catch (e) {}
  return { renames: true, includeAbsences: true }
}

async function askOptions() {
  const o = loadOptions()
  const r2 = await choose("Absences",
    "Ajouter aussi les congés, jours protégés et autres absences (en « journée entière ») ?",
    ["Oui", "Non, seulement les vacations"])
  o.includeAbsences = r2 === 0
  Keychain.set(KC.options, JSON.stringify(o))
  drop(KC.last)   // la prochaine synchro applique tout de suite les nouvelles options
}

// ---------- noms des vacations ----------
// Mêmes règles que le script de synchro (rawKey / fillName / noms suggérés).

const SUGGESTED = {
  "02 - Nodal + Maintenance": "AN - Nodal",
  "09 - Opérateur synthé_": "AN - Synthé",
  "PR-MUT Tech Exploit": "SENAT - Tech Exploit",
}

function suggestion(k) {
  if (SUGGESTED[k]) return SUGGESTED[k]
  if (k.startsWith("PR-TRP")) {
    const rest = k.slice("PR-TRP".length).trim()
    const lang = rest.match(/^(FR|EN|AR)\b/)
    if (lang) return `TRP ${lang[1]} - (horaires)`
    return rest ? `TRP ${rest} - (horaires)` : "TRP - (horaires)"
  }
  return null
}

function fillName(tpl, it) {
  if (!tpl.trim()) return it.description || "Planning"
  const m = (it.horaire || "").match(/^(\d\d):(\d\d)-(\d\d):(\d\d)$/)
  const hours = m ? `${m[1]}h${m[2]}-${m[3]}h${m[4]}` : ""
  return tpl.replace(/\(horaires\)/gi, hours).replace(/\s+/g, " ")
    .replace(/^\s*[-–]\s*|\s*[-–]\s*$/g, "").trim() || it.description || "Planning"
}

function readJSON(k) {
  try { if (has(k)) return JSON.parse(Keychain.get(k)) } catch (e) {}
  return {}
}

async function editNames() {
  const known = readJSON(KC.shifts)
  if (!Object.keys(known).length)
    return message("Aucune vacation connue", "Ouvre d'abord l'app Calendrier pour lancer une synchro, puis reviens ici.")
  const names = readJSON(KC.names)
  const before = JSON.stringify(names)
  const sample = k => ({ description: known[k].ex, horaire: known[k].h })
  const template = k => k in names ? names[k] : (suggestion(k) || known[k].ex)
  const shown = k => fillName(template(k), sample(k))
  const origin = k => k in names ? (names[k] ? "ton nom" : "nom OptiWeb") : suggestion(k) ? "nom suggéré" : "nom OptiWeb"

  async function editOne(k) {
    const ex = known[k].ex, sugg = suggestion(k)
    const a = new Alert()
    a.title = ex
    a.message = "Nom dans le calendrier.\nÉcris (horaires) là où tu veux voir l'horaire réel de la vacation."
      + (known[k].h ? `\nExemple : (horaires) → ${fillName("(horaires)", sample(k))}` : "")
    const prefill = template(k) || ex
    a.addTextField("Nom", prefill)
    a.addAction("Enregistrer")
    a.addAction("Garder le nom OptiWeb")
    if (sugg) a.addAction(`Nom suggéré : ${fillName(sugg, sample(k))}`)
    a.addCancelAction("Annuler")
    const r = await a.presentAlert()
    if (r === 0) {
      const v = a.textFieldValue(0).trim()
      if (v !== prefill) names[k] = v
    } else if (r === 1) names[k] = ""
    else if (r === 2 && sugg) delete names[k]
  }

  const t = new UITable()
  t.showSeparators = true
  function build() {
    t.removeAllRows()
    const head = new UITableRow()
    head.isHeader = true
    head.height = 70
    head.addText("Noms des vacations", "Touche une vacation pour changer le nom affiché dans le calendrier. Ferme pour enregistrer.")
    t.addRow(head)
    const order = { tache: 0, autre: 1, absence: 2, dispo: 3 }
    const keys = Object.keys(known).sort((a, b) =>
      ((order[known[a].kind] ?? 1) - (order[known[b].kind] ?? 1)) || a.localeCompare(b, "fr"))
    for (const k of keys) {
      const row = new UITableRow()
      row.height = 60
      row.dismissOnSelect = false
      row.addText(shown(k), `${known[k].ex} · ${origin(k)}`)
      row.onSelect = async () => { await editOne(k); build(); t.reload() }
      t.addRow(row)
    }
  }
  build()
  await t.present()
  if (JSON.stringify(names) !== before) {
    Keychain.set(KC.names, JSON.stringify(names))
    Keychain.set(KC.quiet, "1")   // pas de notification « changement » pour ces renommages
    drop(KC.last)
    await message("Enregistré", "Les nouveaux noms seront appliqués à la prochaine ouverture de Calendrier.")
  }
}

async function ensureCalendar() {
  try { await Calendar.forEventsByTitle(CALENDAR); return true } catch (e) {}
  try { await Calendar.createForEvents(CALENDAR); return true }
  catch (e) {
    await message("Accès au Calendrier",
      `Impossible de créer le calendrier « ${CALENDAR} ». Autorise Scriptable dans Réglages > Confidentialité et sécurité > Calendriers (Accès complet), puis relance ce script.`)
    return false
  }
}

async function finish(firstTime) {
  const site = has(KC.site) ? Keychain.get(KC.site) : ""
  const text = firstTime
    ? `Ton planning arrivera dans le calendrier « ${CALENDAR} ».\n\nAprès la première synchro, « Noms des vacations » te permettra de renommer chaque vacation.\n\nDernière étape : le raccourci « OptiWeb » et l'automatisation qui lance la synchro à chaque ouverture de Calendrier.`
    : "C'est enregistré. Les changements seront pris en compte à la prochaine ouverture de Calendrier."
  if (site && firstTime) {
    if (await choose("Presque fini", text, ["Ouvrir la suite de l'installation"], "Plus tard") === 0)
      Safari.open(site.replace(/\/?$/, "/") + "#raccourci")
  } else await message(firstTime ? "Presque fini" : "Réglages", text)
}

async function forgetAll() {
  const r = await choose("Tout effacer ?",
    "Ton identifiant, ton mot de passe et tes options seront supprimés de cet iPhone ; la synchro s'arrêtera. Le calendrier « Planning RedBee » n'est pas supprimé (tu peux le faire dans l'app Calendrier).",
    ["Effacer"], "Annuler")
  if (r !== 0) return
  Object.values(KC).filter(k => k !== KC.site).forEach(drop)
  await message("Effacé", "Plus aucun identifiant OptiWeb n'est enregistré sur cet iPhone.")
}

async function main() {
  const configured = has(KC.login) && has(KC.password)
  if (!configured) {
    await message("Planning RedBee", "Bienvenue ! Deux questions et ton planning OptiWeb sera synchronisé avec le Calendrier de l'iPhone.")
    if (!await askCredentials()) return
    await askOptions()
    if (!await ensureCalendar()) return
    return finish(true)
  }
  const blocked = has(KC.blocked)
  const r = await choose("Planning RedBee",
    (blocked ? "⚠️ Synchro en pause : OptiWeb a refusé ton mot de passe. Saisis le nouveau.\n\n" : "")
      + `Compte : ${Keychain.get(KC.login)}`,
    ["Noms des vacations", "Changer mon mot de passe / identifiant", "Absences : afficher ou non", "Suite de l'installation (raccourci)", "Tout effacer de cet iPhone"], "Fermer")
  if (r === 0) await editNames()
  else if (r === 1) { if (await askCredentials()) await finish(false) }
  else if (r === 2) { await askOptions(); await finish(false) }
  else if (r === 3) { await ensureCalendar(); await finish(true) }
  else if (r === 4) await forgetAll()
}

await main()
Script.complete()
