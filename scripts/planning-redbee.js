// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: calendar-alt;

// ==========================================================================
// Synchro planning OptiWeb -> calendrier « Planning RedBee » (iPhone)
// Même logique et mêmes empreintes que optiweb_sync.py sur le Mac :
// les deux peuvent tourner en parallèle sans créer de doublons durables.
// Les réglages personnels (identifiants, options) se font avec le script
// « Planning RedBee – réglages » ; rien de personnel n'est écrit ici.
// ==========================================================================

const VERSION = "2.0"
const CONFIG = {
  calendar: "Planning RedBee",
  daysBack: 14,
  weeksAhead: 12,
  includeAbsences: true,
  includeDisponibilites: false,
  renames: true,            // TRP FR - 05h35-13h00, AN - Nodal… (false : intitulés OptiWeb d'origine)
  notifyOnChange: true,     // notification quand le planning change
  notifyOnSuccess: true,    // bannière « Calendrier RedBee à jour » quand rien n'a changé
  minIntervalMinutes: 5,    // pas plus d'une synchro toutes les 5 min (paramètre « forcer » pour passer outre)
}

const BASE = "https://planning.fr.redbeemedia.com/opti_prod"
const KC_LOGIN = "optiweb-redbee-login"
const KC_PASSWORD = "optiweb-redbee-password"
const KC_OPTIONS = "optiweb-redbee-options"   // {renames, includeAbsences} choisis dans les réglages
const KC_BLOCKED = "optiweb-redbee-blocked"   // présent = mot de passe refusé, on n'insiste pas
const KC_LAST = "optiweb-redbee-last"         // date de la dernière synchro réussie
const KC_NAMES = "optiweb-redbee-names"       // noms personnalisés {intitulé OptiWeb: nom voulu}
const KC_SHIFTS = "optiweb-redbee-shifts"     // vacations déjà vues (pour l'écran des noms)
const KC_QUIET = "optiweb-redbee-quiet"       // noms modifiés : ne pas signaler les renommages qui en découlent

function loadConfig() {
  let o = {}
  try { if (Keychain.contains(KC_OPTIONS)) o = JSON.parse(Keychain.get(KC_OPTIONS)) } catch (e) {}
  const cfg = Object.assign({}, CONFIG)
  for (const k of ["renames", "includeAbsences"]) if (typeof o[k] === "boolean") cfg[k] = o[k]
  try { if (Keychain.contains(KC_NAMES)) cfg.names = JSON.parse(Keychain.get(KC_NAMES)) } catch (e) {}
  return cfg
}

// ---------- logique pure (identique au script Python) -- BEGIN-CORE ----------

const MONTHS = { janv: 1, "févr": 2, fevr: 2, mars: 3, avr: 4, mai: 5, juin: 6,
  juil: 7, "août": 8, aout: 8, sept: 9, oct: 10, nov: 11, "déc": 12, dec: 12 }

const FIXED_TITLES = {
  "02 - Nodal + Maintenance": "AN - Nodal",
  "09 - Opérateur synthé_": "AN - Synthé",
  "PR-MUT Tech Exploit": "SENAT - Tech Exploit",
}

const ENTITIES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  eacute: "é", egrave: "è", ecirc: "ê", agrave: "à", acirc: "â", ccedil: "ç",
  ocirc: "ô", ucirc: "û", ugrave: "ù", icirc: "î", iuml: "ï", euml: "ë",
  Eacute: "É", Egrave: "È", Agrave: "À", Ccedil: "Ç" }

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X"
      ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    return ENTITIES[e] !== undefined ? ENTITIES[e] : m
  })
}

function latin1(bytes) {
  let s = ""
  for (let i = 0; i < bytes.length; i += 4096)
    s += String.fromCharCode.apply(null, bytes.slice(i, i + 4096))
  return s
}

const pad = n => String(n).padStart(2, "0")
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const iso = d => `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
const dayOnly = d => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n,
  d.getHours(), d.getMinutes(), d.getSeconds())

function parseRows(page) {
  const start = page.search(/<table[^>]*class="[^"]*planning_individuel/)
  if (start < 0) return []
  const end = page.indexOf("</table>", start)
  const table = page.slice(start, end < 0 ? undefined : end)
  const rows = []
  const trRe = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi
  let tr
  while ((tr = trRe.exec(table))) {
    const cells = []
    const tdRe = /<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi
    let td
    while ((td = tdRe.exec(tr[2]))) {
      const cls = (td[1].match(/class="([^"]*)"/) || [, ""])[1]
      const txt = decodeEntities(td[2].replace(/<[^>]*>/g, "")).trim()
      cells.push([cls, txt])
    }
    rows.push(cells)
  }
  return rows
}

function parseDay(text, cursor) {
  const m = text.match(/(\d{1,2})\s+([^\s.]+)/)
  if (!m) return null
  const day = parseInt(m[1], 10), mon = MONTHS[m[2].toLowerCase().replace(/\.+$/, "")]
  if (!mon) return null
  let d = new Date(cursor.getFullYear(), mon - 1, day)
  if (d < addDays(cursor, -1)) d = new Date(cursor.getFullYear() + 1, mon - 1, day)
  return d
}

function parsePlanning(page) {
  const m = page.match(/du (\d\d)\/(\d\d)\/(\d{4}) au/)
  if (!m) throw new Error("Titre du planning introuvable (format du site modifié ?).")
  let cursor = new Date(+m[3], +m[2] - 1, +m[1])
  const rows = parseRows(page)
  if (!rows.some(c => c.length && c[0][0].startsWith("date") && c[0][1] !== "Date"))
    throw new Error("Tableau du planning vide ou introuvable : calendrier laissé tel quel.")

  const items = []
  let current = null, previsionnel = false
  for (let cells of rows) {
    if (cells.length === 1 && cells[0][0].includes("previsionnel")) { previsionnel = true; continue }
    if (cells.length && cells[0][0].startsWith("date") && cells[0][1] !== "Date") {
      current = parseDay(cells[0][1], cursor) || current
      cursor = current || cursor
      cells = cells.slice(1)
    }
    if (!current || cells.length !== 6) continue
    const cls = cells[0][0]
    const [horaire, pause, descr, metier, lieu, remarque] = cells.map(c => c[1])
    if (!(horaire || descr)) continue
    const kind = cls.includes("tache") ? "tache" : cls.includes("typeI") ? "absence"
      : cls.includes("marqueur") ? "dispo" : "autre"
    items.push({ date: current, kind, horaire, pause,
      description: descr.replace(/^>+/, "").trim(), metier, lieu, remarque, previsionnel })
  }
  return items
}

function niceTitle(it) {
  const descr = it.description
  if (FIXED_TITLES[descr]) return FIXED_TITLES[descr]
  const m = it.horaire.match(/^(\d\d):(\d\d)-(\d\d):(\d\d)$/)
  if (descr.startsWith("PR-TRP") && m) {
    const hours = `${m[1]}h${m[2]}-${m[3]}h${m[4]}`
    const rest = descr.slice("PR-TRP".length).trim()
    const lang = rest.match(/^(FR|EN|AR)\b/)
    if (lang) return `TRP ${lang[1]} - ${hours}`
    const label = rest.replace(/\s*\d{1,2}h\d\d-?(\d{1,2}h\d\d)?\s*$/, "").trim()
    return label ? `TRP ${label} - ${hours}` : `TRP - ${hours}`
  }
  return descr || it.metier || "Planning"
}

// Noms personnalisés (écran « Noms des vacations » des réglages).
// Clé = intitulé OptiWeb sans l'horaire final (« PR-TRP FR 05h35-13h00 » -> « PR-TRP FR »).
// Valeur = nom voulu ; « (horaires) » y est remplacé par l'horaire réel ;
// valeur vide = garder l'intitulé OptiWeb.
function rawKey(descr) {
  return descr.replace(/\s*\d{1,2}h\d\d-?(\d{1,2}h\d\d)?\s*$/, "").trim()
}

function fillName(tpl, it) {
  if (!tpl.trim()) return it.description || it.metier || "Planning"
  const m = it.horaire.match(/^(\d\d):(\d\d)-(\d\d):(\d\d)$/)
  const hours = m ? `${m[1]}h${m[2]}-${m[3]}h${m[4]}` : ""
  return tpl.replace(/\(horaires\)/gi, hours).replace(/\s+/g, " ")
    .replace(/^\s*[-–]\s*|\s*[-–]\s*$/g, "").trim() || it.description || "Planning"
}

function titleFor(it, cfg) {
  const k = rawKey(it.description)
  if (cfg.names && k && Object.prototype.hasOwnProperty.call(cfg.names, k)) return fillName(cfg.names[k], it)
  return cfg.renames === false ? (it.description || it.metier || "Planning") : niceTitle(it)
}

function toEvents(items, cfg) {
  const events = [], seen = {}
  for (const it of items) {
    if (it.kind === "absence" && !cfg.includeAbsences) continue
    if (it.kind === "dispo" && !cfg.includeDisponibilites) continue
    const notes = []
    if (it.metier) notes.push(`Métier : ${it.metier}`)
    if (it.pause) notes.push(`Pause repas : ${it.pause}`)
    if (it.remarque) notes.push(`Remarque : ${it.remarque}`)
    if (it.previsionnel) notes.push("Prévisionnel")

    let start, end, allday
    const m = it.horaire.match(/^(\d\d):(\d\d)-(\d\d):(\d\d)$/)
    if (m && it.kind !== "absence") {
      const d = it.date
      start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), +m[1], +m[2])
      end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), +m[3], +m[4])
      if (end < start) {
        // vacation qui passe minuit : affichée jusqu'à 23h59 le jour même
        notes.unshift(`Fin réelle : ${m[3]}h${m[4]} (lendemain)`)
        end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59)
      } else if (+end === +start) end = addDays(end, 1)
      allday = false
    } else {
      start = dayOnly(it.date); end = start; allday = true
      if (it.horaire) notes.unshift(`Horaire : ${it.horaire}`)
    }
    const title = titleFor(it, cfg)
    if (title !== it.description && it.description) notes.unshift(`Shift : ${it.description}`)
    let keySrc = [iso(start), iso(end), allday ? "True" : "False", title, it.lieu, ...notes].join("|")
    const n = seen[keySrc] = (seen[keySrc] || 0) + 1
    if (n > 1) keySrc += `|#${n}`
    const key = sha1(utf8(keySrc)).slice(0, 16)
    notes.push(`optiweb-id: ${key}`)
    events.push({ key, title, location: it.lieu, notes: notes.join("\n"), allday, start, end })
  }
  return events
}

function utf8(s) {
  const out = []
  for (const ch of s) {
    let c = ch.codePointAt(0)
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xc0 | c >> 6, 0x80 | c & 63)
    else if (c < 0x10000) out.push(0xe0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63)
    else out.push(0xf0 | c >> 18, 0x80 | c >> 12 & 63, 0x80 | c >> 6 & 63, 0x80 | c & 63)
  }
  return out
}

function sha1(bytes) {
  const rotl = (x, n) => (x << n) | (x >>> (32 - n))
  const ml = bytes.length * 8
  const msg = bytes.slice(); msg.push(0x80)
  while (msg.length % 64 !== 56) msg.push(0)
  for (let i = 7; i >= 0; i--) msg.push(i >= 4 ? 0 : (ml >>> (i * 8)) & 0xff)
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0
  const w = new Array(80)
  for (let o = 0; o < msg.length; o += 64) {
    for (let i = 0; i < 16; i++)
      w[i] = (msg[o + 4 * i] << 24) | (msg[o + 4 * i + 1] << 16) | (msg[o + 4 * i + 2] << 8) | msg[o + 4 * i + 3]
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1)
    let a = h0, b = h1, c = h2, d = h3, e = h4
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? (b & c) | (~b & d) : i < 40 ? b ^ c ^ d : i < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d
      const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6
      const t = (rotl(a, 5) + f + e + k + w[i]) | 0
      e = d; d = c; c = rotl(b, 30); b = a; a = t
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0
  }
  return [h0, h1, h2, h3, h4].map(h => (h >>> 0).toString(16).padStart(8, "0")).join("")
}

// ---------- END-CORE ----------

// ---------- accès au site ----------

const cookies = {}
function keepCookies(req) {
  for (const c of (req.response && req.response.cookies) || []) cookies[c.name] = c.value
}

async function http(path, form) {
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
  const data = await req.load()
  keepCookies(req)
  const ct = (req.response.headers && (req.response.headers["Content-Type"] || req.response.headers["content-type"])) || ""
  return /utf-8/i.test(ct) ? data.toRawString() : latin1(data.getBytes())
}

async function login() {
  if (!Keychain.contains(KC_LOGIN) || !Keychain.contains(KC_PASSWORD))
    throw new Error("Identifiants absents : ouvre Scriptable et lance « Planning RedBee – réglages ».")
  // Après un refus, on ne réessaie plus le même mot de passe à chaque ouverture
  // de Calendrier : plusieurs échecs d'affilée pourraient bloquer le compte OptiWeb.
  if (Keychain.contains(KC_BLOCKED))
    throw new Error("Mot de passe refusé par OptiWeb : synchro en pause. Ouvre Scriptable et lance « Planning RedBee – réglages ».")
  await http("/login")
  const txt = await http("/login?action=loginStd",
    { login: Keychain.get(KC_LOGIN), password: Keychain.get(KC_PASSWORD) })
  let res
  try { res = JSON.parse(txt) } catch (e) { throw new Error("Réponse inattendue du site lors de la connexion.") }
  if (res.status !== "Ok") {
    Keychain.set(KC_BLOCKED, new Date().toISOString())
    throw new Error("Connexion refusée par OptiWeb (mot de passe changé ?). Synchro en pause : ouvre Scriptable et lance « Planning RedBee – réglages ».")
  }
}

async function myPersonId() {
  const page = await http("/journaliste")
  const m = page.match(/id="user_info">([^<]+)</)
  if (!m) throw new Error("Impossible de lire le nom de l'utilisateur connecté.")
  const name = decodeEntities(m[1]).trim()
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const p = page.match(new RegExp(`\\[\\s*\\d+\\s*,\\s*(\\d+)\\s*,\\s*"${esc}"\\s*\\]`))
  if (!p) throw new Error("Collaborateur introuvable dans la liste.")
  return { pid: p[1], name }
}

// Le numéro de collaborateur ne change pas : on le garde dans le trousseau
// (avec l'identifiant et le nom) pour éviter de charger la page /journaliste,
// la plus lente (~1,5 s). Il est revérifié sur la page du planning.
const KC_PERSON = "optiweb-redbee-person"

async function fetchPlanning(from, to, fr) {
  const login = Keychain.get(KC_LOGIN)
  let cached = null
  try {
    if (Keychain.contains(KC_PERSON)) {
      const [l, pid, name] = Keychain.get(KC_PERSON).split("|")
      if (l === login && pid && name) cached = { pid, name }
    }
  } catch (e) {}
  const load = who => http("/journaliste/planning_individuel", {
    filtrePersonne: "2", selectPersonnes: who.pid,
    inputFromDate: fr(from), inputToDate: fr(to),
    amplitude: String(Math.floor((to - from) / 864e5 / 7) + 2),
  })
  const isMine = (page, who) => decodeEntities(page).includes(`de ${who.name}</span>`)
  if (cached) {
    const page = await load(cached)
    if (isMine(page, cached)) return page
    try { Keychain.remove(KC_PERSON) } catch (e) {}
  }
  const me = await myPersonId()
  const page = await load(me)
  try { Keychain.set(KC_PERSON, `${login}|${me.pid}|${me.name}`) } catch (e) {}
  return page
}

// ---------- calendrier ----------

async function sync(cfg) {
  const today = dayOnly(new Date())
  const from = addDays(today, -cfg.daysBack)
  const to = addDays(today, cfg.weeksAhead * 7)
  const fr = d => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`

  await login()
  const page = await fetchPlanning(from, to, fr)
  const items = parsePlanning(page).filter(i => i.date >= from && i.date <= to)
  const events = toEvents(items, cfg)
  if (!events.length) throw new Error("Aucun événement lu (site en maintenance ?) : calendrier laissé tel quel.")
  const newShifts = rememberShifts(items, cfg)

  let cal
  try { cal = await Calendar.forEventsByTitle(cfg.calendar) }
  catch (e) {
    try { cal = await Calendar.createForEvents(cfg.calendar) }
    catch (e2) { throw new Error(`Calendrier « ${cfg.calendar} » introuvable et impossible à créer (accès au Calendrier refusé à Scriptable ?).`) }
  }

  const toEnd = addDays(to, 1)
  const existing = (await CalendarEvent.between(from, toEnd, [cal]))
    .filter(e => e.startDate >= from && e.startDate < toEnd)
  const wanted = {}; events.forEach(e => wanted[e.key] = e)
  const kept = {}, removed = [], added = []
  for (const ev of existing) {
    const m = (ev.notes || "").match(/optiweb-id:\s*([0-9a-f]+)/)
    if (!m) continue                         // ajouté à la main : on n'y touche pas
    if (wanted[m[1]] && !kept[m[1]]) { kept[m[1]] = true; continue }
    // un doublon d'un événement conservé n'est pas un vrai changement
    if (!wanted[m[1]]) removed.push({ title: ev.title, start: ev.startDate,
      endLabel: endLabel(ev.notes, ev.endDate), allday: ev.isAllDay, location: ev.location || "" })
    ev.remove()
  }
  for (const e of events) {
    if (kept[e.key]) continue
    const ev = new CalendarEvent()
    ev.calendar = cal
    ev.title = e.title
    ev.startDate = e.start
    ev.endDate = e.allday ? new Date(e.start.getTime() + 86399000) : e.end
    ev.isAllDay = e.allday
    if (e.location) ev.location = e.location
    ev.notes = e.notes
    ev.save()
    added.push({ title: e.title, start: e.start, endLabel: endLabel(e.notes, e.end),
      allday: e.allday, location: e.location || "" })
  }
  return { total: events.length, added, removed, kept: Object.keys(kept).length,
    changes: describeChanges(removed, added), newShifts }
}

// Garde la liste des intitulés rencontrés (exemple, horaire, dernière date),
// lue par l'écran « Noms des vacations » des réglages. Renvoie les intitulés
// jamais vus et sans nom choisi, pour les signaler dans la notification.
function rememberShifts(items, cfg) {
  let known = {}
  try { if (Keychain.contains(KC_SHIFTS)) known = JSON.parse(Keychain.get(KC_SHIFTS)) } catch (e) {}
  const firstTime = !Object.keys(known).length
  const fresh = []
  for (const it of items) {
    if (it.kind === "absence" && !cfg.includeAbsences) continue
    if (it.kind === "dispo" && !cfg.includeDisponibilites) continue
    const k = rawKey(it.description)
    if (!k) continue
    const day = ymd(it.date)
    const prev = known[k]
    if (!prev) {
      known[k] = { ex: it.description, h: it.horaire, last: day, kind: it.kind }
      if (!firstTime && !(cfg.names && k in cfg.names) && !fresh.includes(it.description)) fresh.push(it.description)
    } else if (day >= prev.last) { prev.ex = it.description; prev.h = it.horaire; prev.last = day }
  }
  try { Keychain.set(KC_SHIFTS, JSON.stringify(known)) } catch (e) {}
  return fresh
}

// Transforme les suppressions/ajouts en lignes lisibles, par jour :
//   « 27/11 : TRP FR - 14h50-00h45 → TRP FR - 16h50-00h45 »  (modifié)
//   « 27/11 : + TRP FR - 16h50-00h45 »                       (nouveau)
//   « 27/11 : annulé TRP FR - 14h50-00h45 »                  (supprimé)
// Un changement qui ne touche que les notes (ex. prévisionnel -> validé)
// n'est pas signalé.
// Heure de fin réelle (« 00h45 » pour une vacation affichée jusqu'à 23h59)
function endLabel(notes, end) {
  const m = (notes || "").match(/Fin réelle : (\d\dh\d\d)/)
  return m ? m[1] : `${pad(end.getHours())}h${pad(end.getMinutes())}`
}

function describeChanges(removed, added) {
  const sig = e => [e.title, e.allday ? ymd(e.start) : iso(e.start),
    e.allday ? "" : e.endLabel, e.location].join("|")
  const addSigs = {}, remSigs = {}
  added.forEach(e => addSigs[sig(e)] = (addSigs[sig(e)] || 0) + 1)
  removed.forEach(e => remSigs[sig(e)] = (remSigs[sig(e)] || 0) + 1)
  const rem = removed.filter(e => !(addSigs[sig(e)] > 0 && addSigs[sig(e)]--))
  const add = added.filter(e => !(remSigs[sig(e)] > 0 && remSigs[sig(e)]--))
  const byDay = {}
  for (const e of rem) (byDay[ymd(e.start)] = byDay[ymd(e.start)] || { r: [], a: [] }).r.push(e)
  for (const e of add) (byDay[ymd(e.start)] = byDay[ymd(e.start)] || { r: [], a: [] }).a.push(e)
  const lines = []
  for (const day of Object.keys(byDay).sort()) {
    const { r, a } = byDay[day]
    const d = `${day.slice(8, 10)}/${day.slice(5, 7)}`
    const n = Math.max(r.length, a.length)
    for (let i = 0; i < n; i++) {
      if (r[i] && a[i]) lines.push(`${d} : ${describeModification(r[i], a[i])}`)
      else if (a[i]) lines.push(`${d} : + ${a[i].title}`)
      else lines.push(`${d} : annulé ${r[i].title}`)
    }
  }
  return lines
}

function describeModification(o, n) {
  const hrs = e => e.allday ? "journée"
    : `${pad(e.start.getHours())}h${pad(e.start.getMinutes())}-${e.endLabel}`
  if (o.title !== n.title) {
    // titre sans horaires (ex. « AN - Nodal ») : on précise les horaires s'ils changent aussi
    const withH = (e, other) => (!/\d\dh\d\d/.test(e.title) && hrs(e) !== hrs(other)) ? `${e.title} (${hrs(e)})` : e.title
    return `${withH(o, n)} → ${withH(n, o)}`
  }
  if (hrs(o) !== hrs(n)) return `${n.title} : ${hrs(o)} → ${hrs(n)}`
  return `${n.title} : lieu ${o.location || "—"} → ${n.location || "—"}`
}

function changesText(lines, max) {
  if (lines.length <= max) return lines.join("\n")
  return lines.slice(0, max - 1).join("\n") + `\n… et ${lines.length - max + 1} autre(s)`
}

// Depuis une mise à jour d'iOS (nov. 2026), l'action Raccourcis « Run saved script » exécute le script
// dans l'app Scriptable en arrière-plan (config.runsInApp vaut alors true) :
// toute fenêtre ou notification affichée par le script y provoque l'erreur
// « The interaction requires Scriptable ». Ce script n'affiche donc JAMAIS rien :
// il renvoie le texte à Raccourcis, qui l'affiche avec « Afficher la notification ».
// La saisie des identifiants se fait dans le script « Planning RedBee – réglages ».
async function main() {
  // Paramètres facultatifs : « silencieux » (rien si aucun changement), « forcer » (ignore le délai minimal)
  const param = String(args.shortcutParameter || "").toLowerCase()
  const silent = param.includes("silencieux"), force = param.includes("forcer")
  const cfg = loadConfig()
  let output = ""
  try { if (Keychain.contains("optiweb-redbee-step")) Keychain.remove("optiweb-redbee-step") } catch (e) {}
  let last = 0
  try { if (Keychain.contains(KC_LAST)) last = Date.parse(Keychain.get(KC_LAST)) || 0 } catch (e) {}
  const recent = !force && Date.now() - last < cfg.minIntervalMinutes * 60000 && Date.now() >= last
  if (recent) {
    // synchronisé il y a moins de quelques minutes : on n'interroge pas le site de nouveau
    output = cfg.notifyOnSuccess && !silent ? "Calendrier RedBee à jour" : ""
    console.log("Synchro récente : site non interrogé.")
  } else try {
    const r = await sync(cfg)
    try { Keychain.set(KC_LAST, new Date().toISOString()) } catch (e) {}
    console.log(`${r.added.length} ajouté(s), ${r.removed.length} supprimé(s), ${r.kept} inchangé(s)`)
    const quiet = Keychain.contains(KC_QUIET)
    if (quiet) try { Keychain.remove(KC_QUIET) } catch (e) {}
    const extra = r.newShifts.map(d => `Nouvelle vacation « ${d} » : tu peux la renommer dans Planning RedBee – réglages`)
    if (cfg.notifyOnChange && r.changes.length && !quiet)
      output = `Planning RedBee : ${r.changes.length} changement(s)\n` + changesText(r.changes, 6)
        + (extra.length ? "\n" + extra.join("\n") : "")
    else if (extra.length) output = extra.join("\n")
    else if (quiet && !silent) output = "Calendrier RedBee à jour (noms des vacations appliqués)"
    else if (cfg.notifyOnSuccess && !silent)
      output = "Calendrier RedBee à jour"
  } catch (e) {
    output = `Planning RedBee : synchro impossible\n${e.message}`
  }
  console.log(output)
  Script.setShortcutOutput(output)
  Script.complete()
}

await main()
