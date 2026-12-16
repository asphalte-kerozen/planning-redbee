// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: download;

// Installation et mise à jour de « Planning RedBee ».
// Télécharge les deux scripts depuis la page officielle d'installation
// (SITE ci-dessous), puis ouvre les réglages. Relance-le pour mettre à jour.
const SITE = "__SITE__"
const FILES = {
  "planning-redbee.js": "Planning RedBee.js",
  "planning-redbee-reglages.js": "Planning RedBee – réglages.js",
}
const OLD = ["Planning RedBee – identifiants.js"]

async function main() {
  const icloud = module.filename.includes("/Mobile Documents/")
  const fm = icloud ? FileManager.iCloud() : FileManager.local()
  const dir = fm.documentsDirectory()
  const got = {}
  for (const [src, dst] of Object.entries(FILES)) {
    const req = new Request(`${SITE}scripts/${src}?t=${Date.now()}`)
    req.timeoutInterval = 30
    req.onRedirect = r => r.url.startsWith(SITE) ? r : null   // jamais ailleurs que sur la page officielle
    const code = await req.loadString()
    // garde-fou : on n'installe qu'un script complet qui parle uniquement à OptiWeb
    if (req.response.statusCode !== 200 || !code.includes('const BASE = "https://planning.fr.redbeemedia.com/opti_prod"'))
      throw new Error(`Téléchargement de « ${dst} » incorrect (code ${req.response.statusCode}).`)
    got[dst] = code
  }
  for (const [dst, code] of Object.entries(got)) fm.writeString(fm.joinPath(dir, dst), code)
  for (const old of OLD) { const p = fm.joinPath(dir, old); if (fm.fileExists(p)) fm.remove(p) }
  Keychain.set("optiweb-redbee-site", SITE)
  const version = (got["Planning RedBee.js"].match(/const VERSION = "([^"]+)"/) || [, "?"])[1]
  const a = new Alert()
  a.title = "Planning RedBee installé"
  a.message = `Version ${version}. Étape suivante : tes identifiants OptiWeb.\n\nGarde ce script : relance-le plus tard pour mettre à jour.`
  a.addAction("Continuer")
  await a.presentAlert()
  Safari.open("scriptable:///run/" + encodeURIComponent("Planning RedBee – réglages"))
}

try { await main() } catch (e) {
  const a = new Alert(); a.title = "Installation impossible"
  a.message = `${e.message}\n\nVérifie ta connexion internet puis relance ce script.`
  a.addAction("OK"); await a.presentAlert()
}
Script.complete()
