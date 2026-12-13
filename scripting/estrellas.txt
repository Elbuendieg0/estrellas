import { Script, Intent, Navigation, VStack, Text, Spacer, useState } from "scripting"

// ⭐ Estrellas: actualiza el tag e-ink del niño que lo presione, SIN lista de dispositivos.
// App Scripting (iPhone). Va en index.tsx. Se puede correr tocando la tarjeta o desde Atajos/Siri.
// Mismo archivo sirve como index.tsx (app) y como intent.tsx (Atajos en segundo plano, entrada de texto).
// Recibe la respuesta de Siri ("Listo, Mau ganó 1…") y solo actualiza el tag del niño mencionado.
// La primera vez pide el enlace de Google (el que termina en /exec) y lo guarda en este iPhone.

const TAGS: Record<string, string> = { "4CE100000580": "MAU", "4CE10000078E": "JULIA" }
const SERVICIO = "00002760-08c2-11e1-9073-0e8ac72e1001"
const ESCRIBIR = "00002760-08c2-11e1-9073-0e8ac72e0001"
const AVISOS = "00002760-08c2-11e1-9073-0e8ac72e0002"
const SEGUNDOS = Script.env === "index" ? 45 : 25   // en segundo plano iOS da poco tiempo
const PAGINA = 1211, OCUPADO = 104

const lineas: string[] = []
let aviso = (t: string) => {}   // la pantalla de Siri lo reemplaza para mostrar el último mensaje
const log = (t: string) => { lineas.push(t); console.log(t); aviso(t) }

// Pantalla sencilla cuando lo abre Siri: qué hacer y cómo va (sin botones que tocar).
function Pantalla(props: { titulo: string }) {
  const [msg, setMsg] = useState("Escuchando…")
  aviso = setMsg
  return <VStack padding={30} spacing={24}>
    <Spacer />
    <Text font={64}>⭐</Text>
    <Text font="largeTitle" multilineTextAlignment="center">{props.titulo}</Text>
    <Text font="title3" foregroundStyle="secondaryLabel" multilineTextAlignment="center">{msg}</Text>
    <Spacer />
  </VStack>
}
const espera = (ms: number) => new Promise(r => setTimeout(r, ms))
const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, "0")).join("").toUpperCase()
const titulo = (s: string) => s.charAt(0) + s.slice(1).toLowerCase()
const igual = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const enApp = Script.env === "index"

// ---------- protocolo XTE/XTEK (igual que protocolo.js e inktag.py) ----------
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const suma = (a: ArrayLike<number>, desde = 0) => { let s = 0; for (let i = desde; i < a.length; i++) s += a[i]; return s }

function rleMitad(d: Uint8Array, mitad: number): number[] {
  const mid = d.length >> 1, ini = mitad === 0 ? 0 : mid, fin = mitad === 0 ? mid : d.length
  const out: number[] = []
  let i = ini
  while (i < fin) {
    const b = d[i]; let j = i + 1
    while (j < fin && d[j] === b) j++
    let n = j - i
    while (n > 255) { out.push(255, b); n -= 255 }
    if (n) out.push(n, b)
    i = j
  }
  return out
}

function xtek(raw: Uint8Array, w: number, h: number): Uint8Array {
  const rle = rleMitad(raw, 0).concat(rleMitad(raw, 1))
  const flag = rle.length <= raw.length ? 1 : 0
  const cuerpo = flag ? rle : Array.from(raw)
  const cab = [0x58, 0x54, 0x45, 0x4b, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]
  const img = [0, 0, 0, 0, 0, 0, 0, 0, ...u32(w), ...u32(h), flag, ...u32(cuerpo.length)]
  const buf = new Uint8Array(cab.length + img.length + cuerpo.length)
  buf.set(cab, 0); buf.set(img, cab.length); buf.set(cuerpo, cab.length + img.length)
  buf.set(u32(buf.length), 8); buf.set(u32(cab.length), 13); buf.set(u32(suma(buf, 12) >>> 0), 4)
  return buf
}

function paginas(x: Uint8Array): Uint8Array[] {
  const total = Math.ceil(x.length / PAGINA), out: Uint8Array[] = []
  for (let i = 0; i < total; i++) {
    const trozo = x.slice(i * PAGINA, (i + 1) * PAGINA), n = trozo.length + 9
    const p = new Uint8Array(n)
    p.set([0x58, 0x54, 0x45, 2, (n >> 8) & 255, n & 255, 0, total, i], 0); p.set(trozo, 9)
    p[6] = suma(p, 7) & 255
    out.push(p)
  }
  return out
}

function comando(cmd: number, params: number[] = []): Uint8Array {
  const c = new Uint8Array(7 + params.length)
  c.set([0x58, 0x54, 0x45, 1, c.length, 0, cmd & 255, ...params.map(p => p & 255)])
  c[5] = suma(c, 6) & 255
  return c
}

// ---------- Google ----------
async function enlace(): Promise<string> {
  // Enlace de instalación (mandado por mensaje privado): scripting://run_single/Estrellas%20tag?api=…/exec
  const nuevo = String((Script.queryParameters || {}).api || "").trim()
  if (/^https:\/\/script\.google\.com\/.+\/exec$/.test(nuevo)) Storage.set("api", nuevo)
  let api = Storage.get<string>("api")
  if (api) return api
  if (!enApp) throw new Error("Abre una vez el script desde la app Scripting para pegar el enlace de Google.")
  api = await Dialog.prompt({ title: "Enlace de Google", message: "Pega el enlace de la app de Google (termina en /exec).", placeholder: "https://script.google.com/macros/s/…/exec" })
  if (!api || !/^https:\/\/script\.google\.com\/.+\/exec$/.test(api.trim())) throw new Error("Ese enlace no parece el correcto.")
  Storage.set("api", api.trim())
  return api.trim()
}

async function imagenDe(api: string, nombre: string) {
  const r = await fetch(`${api}?accion=imagen&nombre=${encodeURIComponent(nombre)}`)
  const d = await r.json()
  if (d.error || !d.imagen) throw new Error(d.texto || "Google no mandó la imagen")
  const raw = Data.fromBase64String(d.imagen)!.toUint8Array()!
  return { raw, hoy: d.hoy as number, semana: d.semana as number }
}

// ---------- Bluetooth ----------
async function buscarTag(solo: string | null): Promise<{ peripheral: any, nombre: string } | null> {
  let hallado: { peripheral: any, nombre: string } | null = null
  let desperto = false
  const vistos = new Set<string>(), avisados = new Set<string>()
  try {
  await BluetoothCentralManager.startScan((peripheral, adv) => {
    vistos.add(String(peripheral.identifier || peripheral.id || peripheral.name || Math.random()))
    const md = adv.manufacturerData ? adv.manufacturerData.toUint8Array() : null
    if (!md || md.length < 2 || md[0] !== 0x58 || md[1] !== 0x52 || hallado) return
    if (md.length < 18) { if (!desperto) { desperto = true; log("Un tag despertó. Presiónalo otra vez 👆") } return }
    const nombre = TAGS[hex(md.slice(md.length - 6))]
    if (nombre && (!solo || nombre === solo)) hallado = { peripheral, nombre }
    else if (nombre && solo && !avisados.has(nombre)) {
      avisados.add(nombre)
      log(`Ese es el tag de ${titulo(nombre)} 🙃 Presiona el de ${titulo(solo)}.`)
    }
  }, { allowDuplicates: true })
  for (let i = 0; i < SEGUNDOS * 4 && !hallado; i++) await espera(250)
  await BluetoothCentralManager.stopScan()
  } catch (e) { log("El Bluetooth no arrancó: " + e) }
  log(`Aparatos Bluetooth vistos: ${vistos.size}`)
  return hallado
}

// UUID en cualquier formato (mayúsculas, sin guiones, corto de 4 dígitos) -> forma larga en minúsculas.
function normal(u: string): string {
  const h = String(u || "").toLowerCase().replace(/[^0-9a-f]/g, "")
  if (h.length === 4) return "0000" + h + "00001000800000805f9b34fb"
  if (h.length === 8) return h + "00001000800000805f9b34fb"
  return h
}
const mismoUUID = (a: string, b: string) => normal(a) === normal(b)

// Esta app entrega los servicios por su aviso onDiscoverServices; se espera ese aviso.
async function servicioDe(p: any): Promise<any> {
  for (const filtro of [undefined, [SERVICIO]] as any[]) {
    const lista: any[] = await new Promise(ok => {
      const t = setTimeout(() => ok(p.services || []), 6000)
      p.onDiscoverServices = (err: any, srv: any[] | null) => { clearTimeout(t); ok(srv || p.services || []) }
      p.discoverServices(filtro).catch(() => {})
    })
    log("Servicios: " + (lista.map((x: any) => x.uuid).join(", ") || "ninguno"))
    const s = lista.find((x: any) => mismoUUID(x.uuid, SERVICIO))
    if (s) return s
  }
  throw new Error("el tag no tiene el servicio de imagen")
}

async function caracteristicasDe(p: any, svc: any): Promise<any[]> {
  const lista: any[] = await new Promise(ok => {
    const t = setTimeout(() => ok(svc.characteristics || []), 6000)
    p.onDiscoverCharacteristics = (err: any, chs: any[] | null) => { clearTimeout(t); ok(chs || svc.characteristics || []) }
    p.discoverCharacteristics(svc).catch(() => {})
  })
  log("Características: " + (lista.map((c: any) => c.uuid).join(", ") || "ninguna"))
  return lista
}

async function enviar(p: any, raw: Uint8Array, progreso: (s: string) => void = () => {}) {
  const x = xtek(raw, 200, 200), lista = paginas(x)
  const t0 = Date.now()
  const seg = () => ((Date.now() - t0) / 1000).toFixed(1) + " s"
  progreso("Conectando…")
  await BluetoothCentralManager.connect(p)
  try {
    const svc = await servicioDe(p)
    const chs = await caracteristicasDe(p, svc)
    const wr = chs.find((c: any) => mismoUUID(c.uuid, ESCRIBIR)), nt = chs.find((c: any) => mismoUUID(c.uuid, AVISOS))
    if (!wr || !nt) throw new Error("faltan características del tag: " + chs.map((c: any) => c.uuid).join(", "))

    const cola: Uint8Array[] = []
    let esperando: ((d: Uint8Array) => void) | null = null
    await p.subscribe(nt, (err: any, valor: any) => {
      if (err || !valor) return
      const d = valor.toUint8Array()
      if (esperando) { const f = esperando; esperando = null; f(d) } else cola.push(d)
    })
    const siguiente = (ms: number) => cola.length ? Promise.resolve(cola.shift()!) :
      new Promise<Uint8Array>((ok, mal) => {
        const t = setTimeout(() => { esperando = null; mal(new Error("el tag no respondió")) }, ms)
        esperando = d => { clearTimeout(t); ok(d) }
      })
    const escribir = async (b: Uint8Array) => {
      for (let k = 0; k < 200 && !p.canSendWriteWithoutResponse; k++) await espera(5)
      await p.writeValue(wr, Data.fromUint8Array(b)!, "withoutResponse")
    }
    const pedir = async (cmd: Uint8Array, ms = 15000) => {
      for (let k = 0; k < 40; k++) {
        await escribir(cmd)
        let r: Uint8Array
        do { r = await siguiente(ms) } while (!(r.length > 6 && r[6] === cmd[6]))
        if (r.length > 7 && r[7] === OCUPADO) { await espera(800); continue }
        return r
      }
      throw new Error("el tag sigue ocupado")
    }

    const PEDAZO = Math.max(20, Math.min(180, p.maxWriteValueLength("withoutResponse")))
    const PAUSA = PEDAZO <= 20 ? 6 : 20
    log(`Conectado (${seg()}), pedazos de ${PEDAZO} bytes`)
    progreso("Conectado")
    progreso("Borrando")
    let r = await pedir(comando(1, u32(x.length)))
    if (r.length > 7 && r[7] !== 0 && r[7] !== 255) throw new Error("el tag rechazó la imagen (" + r[7] + ")")
    await espera(200)

    let todo = lista.map((_, i) => i)
    for (let ronda = 0; ronda < 4; ronda++) {
      for (const [j, i] of todo.entries()) {
        const pg = lista[i]
        progreso(`Enviando imagen ${Math.round(100 * j / todo.length)}%`)
        for (let k = 0; k < pg.length; k += PEDAZO) { await escribir(pg.slice(k, k + PEDAZO)); await espera(PAUSA) }
      }
      await espera(300)
      progreso("Pidiendo que se dibuje")
      r = await pedir(comando(4, [0]), 30000)
      if (r.length <= 7 || r[7] === 0 || r[7] === 255) { log(`Imagen enviada en ${seg()}`); return }
      const faltan: number[] = []
      for (let i = 0; i < lista.length; i++) {
        const byte = r[8 + (i >> 3)]
        if (byte !== undefined && ((byte >> (7 - (i % 8))) & 1) === 0) faltan.push(i)
      }
      if (!faltan.length) throw new Error("respuesta rara del tag: " + hex(r.slice(0, 12)))
      todo = faltan
      log(`Reenviando ${faltan.length} partes…`)
      progreso("Reconectando")
    }
    throw new Error("el tag no aceptó la imagen")
  } finally {
    try { await BluetoothCentralManager.disconnect(p) } catch (e) { /* ya desconectado */ }
  }
}

// ---------- principal ----------
async function main(): Promise<string> {
  // Desde Siri llega la respuesta del atajo ("Listo, Mau ganó 1…"); desde la app no llega nada.
  const entrada = String(Object.entries(Script.queryParameters || {}).filter(([k]) => k !== "api").map(([, v]) => v).join(" ") ||
    (typeof Intent !== "undefined" && Intent.shortcutParameter && Intent.shortcutParameter.value) || "").trim()
  const desdeSiri = entrada.length > 0
  const mayus = entrada.toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  const mencionados = Object.values(TAGS).filter(n => new RegExp("\\b" + n + "\\b").test(mayus))
  log("Recibí: " + (entrada || "(nada)"))
  if (desdeSiri && !/^LISTO/.test(mayus)) return ""   // solo contó estrellas o no entendió: no hay nada que dibujar
  const solo = mencionados.length === 1 ? mencionados[0] : null
  const api = await enlace()
  if (enApp && desdeSiri) Navigation.present({ element: <Pantalla titulo={`Presiona el tag${solo ? " de " + titulo(solo) : ""} DOS veces`} /> })
  if (enApp && !desdeSiri) await Dialog.alert({ title: "⭐ Estrellas", message: `Toca OK y presiona el tag${solo ? " de " + titulo(solo) : ""} DOS veces.` })
  log(`Escuchando ${SEGUNDOS} s…`)
  const tag = await buscarTag(solo)
  if (!tag) return `No vi ${solo ? "el tag de " + titulo(solo) : "ningún tag"}. Presiónalo dos veces y vuelve a intentar.`
  log(`¡Es el tag de ${titulo(tag.nombre)}!`)
  const img = await imagenDe(api, tag.nombre)
  for (let intento = 1; intento <= 3; intento++) {
    try {
      await enviar(tag.peripheral, img.raw)
      return `Listo ✨ El tag de ${titulo(tag.nombre)} ya muestra ${img.hoy} de 5 estrellas (semana ${img.semana}/25).`
    } catch (e) {
      log(`Intento ${intento} falló: ${e}`)
      if (intento === 3) throw e
      await espera(700)
    }
  }
  return "No se pudo."
}

// ---------- modo página: la app de los niños dentro de Scripting ----------
// La página (la misma de Safari) dibuja la imagen; aquí se escucha a los tags y se manda por Bluetooth.
const WEB_NINOS = "https://elbuendieg0.github.io/estrellas/"

async function modoPagina() {
  const entrada = String(Object.entries(Script.queryParameters || {}).filter(([k]) => k !== "api").map(([, v]) => v).join(" ")).trim()
  const mayus = entrada.toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  if (entrada && !/^LISTO/.test(mayus)) return          // Siri solo contó estrellas: nada que dibujar
  const pedidos = Object.values(TAGS).filter(n => new RegExp("\\b" + n + "\\b").test(mayus))
  const desdeSiri = !!entrada
  const api = await enlace()

  const web = new WebViewController()
  const js = (codigo: string) => web.evaluateJavaScript(codigo).catch(() => {})
  const aPagina = (fn: string, ...args: any[]) => js(`window.${fn} && window.${fn}(${args.map(x => JSON.stringify(x)).join(",")})`)

  const vistos: Record<string, { p: any, t: number }> = {}   // último anuncio con ID de cada niño
  const listos = new Set<string>()                          // niños ya actualizados en esta sesión de Siri
  const enviadoEn: Record<string, number> = {}             // tras mandar, el tag sigue anunciándose ~40 s: no repetir
  let ocupado = false, escuchando = false, autoOn = true, cerrado = false, ultimoDesperto = 0

  const alAnuncio = (peripheral: any, adv: any) => {
    const md = adv.manufacturerData ? adv.manufacturerData.toUint8Array() : null
    if (!md || md.length < 2 || md[0] !== 0x58 || md[1] !== 0x52 || ocupado) return
    if (md.length < 18) {
      if (Date.now() - ultimoDesperto > 8000) { ultimoDesperto = Date.now(); aPagina("avisoNativo", "Un tag despertó. Presiónalo otra vez 👆") }
      return
    }
    const nombre = TAGS[hex(md.slice(md.length - 6))]
    if (!nombre) return
    const antes = vistos[nombre]
    vistos[nombre] = { p: peripheral, t: Date.now() }
    if (antes && Date.now() - antes.t < 15000) return     // mismo despertar: ya se avisó
    if (Date.now() - (enviadoEn[nombre] || 0) < 60000) return
    if (!autoOn) return
    if (desdeSiri && pedidos.length && !pedidos.includes(nombre)) {
      aPagina("avisoNativo", `Ese es el tag de ${titulo(nombre)} 🙃 Presiona el de ${pedidos.map(titulo).join(" o ")}.`)
      return
    }
    aPagina("anuncioNativo", nombre)                       // la página arma la imagen y llama a "tag"
  }
  const escuchar = async () => {
    if (escuchando || cerrado) return
    escuchando = true
    try { await BluetoothCentralManager.stopScan() } catch (e) {}
    try { await BluetoothCentralManager.startScan(alAnuncio, { allowDuplicates: true }) }
    catch (e) { escuchando = false; aPagina("avisoNativo", "El Bluetooth no arrancó: " + e) }
  }
  const pausar = async () => { if (!escuchando) return; escuchando = false; try { await BluetoothCentralManager.stopScan() } catch (e) {} }

  // La página manda { nombre, imagen(base64 10000 bytes) } y espera hasta que el tag la acepte.
  await web.addScriptMessageHandler("tag", async (msg: any) => {
    const nombre = String(msg && msg.nombre || "")
    // Con el botón de la página puede que el tag aún no despierte: se le espera hasta 30 s.
    const reciente = () => vistos[nombre] && Date.now() - vistos[nombre].t < 20000
    if (!reciente()) {
      aPagina("progresoNativo", nombre, `Presiona el tag de ${titulo(nombre)} dos veces 👆`)
      escuchar()
      for (let i = 0; i < 120 && !reciente() && !cerrado; i++) await espera(250)
      if (!reciente()) throw new Error(`Presiona el tag de ${titulo(nombre)} dos veces y vuelve a intentar.`)
    }
    const v = vistos[nombre]
    ocupado = true
    await pausar()
    try {
      const raw = Data.fromBase64String(msg.imagen)!.toUint8Array()!
      let error: any = null
      for (let intento = 1; intento <= 3; intento++) {
        try { await enviar(v.p, raw, s => aPagina("progresoNativo", nombre, s)); error = null; break }
        catch (e) { error = e; log(`Intento ${intento} falló: ${e}`); await espera(700) }
      }
      if (error) throw new Error(String(error && error.message || error))
      enviadoEn[nombre] = Date.now()
      listos.add(nombre)
      if (desdeSiri && (pedidos.length ? pedidos.every(n => listos.has(n)) : true))
        setTimeout(() => { cerrado = true; web.dismiss() }, 3500)   // ya quedó: regresa solo
      return "ok"
    } finally {
      ocupado = false
      escuchar()
    }
  })
  await web.addScriptMessageHandler("auto", async (on: any) => { autoOn = !!on; if (autoOn) escuchar(); else pausar(); return autoOn })

  await web.loadURL(WEB_NINOS + "?nativo=1&v=" + Date.now() + "#api=" + encodeURIComponent(api))
  const presentada = web.present({ fullscreen: true })
  await web.waitForLoad()
  await espera(600)
  if (desdeSiri) {
    const quien = pedidos.length ? pedidos.map(titulo).join(" o ") : "del niño"
    aPagina("avisoNativo", `Presiona el tag de ${quien} DOS veces 👆`, 45000)
    setTimeout(() => {
      if (cerrado || listos.size) return
      aPagina("avisoNativo", `No vi el tag de ${quien}. Vuelve a pedírselo a Siri.`)
      setTimeout(() => { cerrado = true; web.dismiss() }, 5000)
    }, SEGUNDOS * 1000)
  }
  escuchar()
  try { await presentada } catch (e) { /* iOS cerró la página (otra corrida la reemplazó): es un cierre normal */ }
  finally {
    cerrado = true
    await pausar()
    try { await BluetoothCentralManager.stopScan() } catch (e) {}
    try { web.dispose() } catch (e) {}
  }
}

if (enApp) {
  modoPagina()
    .catch(async e => {
      try { await BluetoothCentralManager.stopScan() } catch (x) {}
      const m = String(e && e.message || e)
      if (/disposed/i.test(m)) return            // la página ya se cerró: no es un error para el usuario
      await Dialog.alert({ title: "Estrellas", message: "❌ " + m })
    })
    .then(() => Script.exit())
} else {
  main()
    .then(t => { log(t); return t })
    .catch(e => { const t = "❌ " + (e && e.message || e); log(t); return t })
    .then(async t => {
      const desdeSiri = !!(Object.keys(Script.queryParameters || {}).filter(k => k !== "api").length || (typeof Intent !== "undefined" && Intent.shortcutParameter))
      if (enApp && !desdeSiri) await Dialog.alert({ title: "Resultado", message: lineas.slice(-14).join("\n") })
      if (enApp && desdeSiri && t) await espera(t.startsWith("Listo") ? 2500 : 6000)   // que se alcance a leer
      Script.exit(Script.env === "index" ? t : Intent.text(lineas.join("\n") || "(sin registro)"))
    })
}
