  // Lien iCloud du raccourci « OptiWeb » (vide = instructions manuelles)
  const SHORTCUT_URL = "https://www.icloud.com/shortcuts/6382b4a4deec4e26b9866d2872aaf7d1"

  const base = location.href.replace(/[#?].*$/, "").replace(/[^/]*$/, "")
  let installer = null
  fetch("installateur.js", { cache: "no-store" })
    .then(r => r.ok ? r.text() : Promise.reject())
    .then(t => { installer = t.replace("__SITE__", base) })
    .catch(() => {})

  document.getElementById("copy").addEventListener("click", async () => {
    if (!installer) { alert("Le code n'est pas encore chargé : vérifie ta connexion et réessaie."); return }
    try {
      await navigator.clipboard.writeText(installer)
    } catch (e) {
      const ta = document.createElement("textarea")
      ta.value = installer; document.body.appendChild(ta); ta.select()
      document.execCommand("copy"); ta.remove()
    }
    document.getElementById("copied").classList.add("show")
  })

  if (SHORTCUT_URL) {
    document.getElementById("shortcut-btn").href = SHORTCUT_URL
    document.getElementById("shortcut-link").hidden = false
    document.getElementById("shortcut-manual").hidden = true
  }

  const tabs = { ios: document.getElementById("tab-ios"), android: document.getElementById("tab-android") }
  function show(which) {
    for (const k in tabs) {
      tabs[k].setAttribute("aria-selected", String(k === which))
      document.getElementById(k).hidden = k !== which
    }
  }
  tabs.ios.onclick = () => show("ios")
  tabs.android.onclick = () => show("android")
  if (/android/i.test(navigator.userAgent)) show("android")
