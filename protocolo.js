// Protocolo BLE de los tags e-ink de InkCute (XTE/XTEK). Mismo algoritmo que inktag.py.
(function (global) {
  const SERVICE = '00002760-08c2-11e1-9073-0e8ac72e1001';
  const WRITE = '00002760-08c2-11e1-9073-0e8ac72e0001';
  const NOTIFY = '00002760-08c2-11e1-9073-0e8ac72e0002';
  const PAGE_PAYLOAD = 1211;
  const BUSY = 104;
  // Pantalla 4 colores: [r, g, b, código del tag]
  const PALETTE = [[0, 0, 0, 0], [255, 255, 255, 1], [255, 255, 0, 2], [255, 0, 0, 3]];

  /** RGBA (ImageData.data) -> códigos 0..3 por píxel, color más cercano. */
  function toCodes(rgba, w, h) {
    const out = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
      let best = 0, dist = Infinity;
      for (const p of PALETTE) {
        const d = (r - p[0]) ** 2 + (g - p[1]) ** 2 + (b - p[2]) ** 2;
        if (d < dist) { dist = d; best = p[3]; }
      }
      out[i] = best;
    }
    return out;
  }

  function packTwoBit(codes, w, h) {
    const row = Math.ceil(w / 4);
    const out = new Uint8Array(row * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        out[y * row + (x >> 2)] |= (codes[y * w + x] & 3) << (6 - (x % 4) * 2);
      }
    }
    return out;
  }

  function rleHalf(data, half) {
    const mid = data.length >> 1;
    const start = half === 0 ? 0 : mid, end = half === 0 ? mid : data.length;
    const out = [];
    let i = start;
    while (i < end) {
      const b = data[i];
      let j = i + 1;
      while (j < end && data[j] === b) j++;
      let n = j - i;
      while (n > 255) { out.push(255, b); n -= 255; }
      if (n) out.push(n, b);
      i = j;
    }
    return out;
  }

  function u32(n) {
    return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  }

  function sum(arr, from) {
    let s = 0;
    for (let i = from || 0; i < arr.length; i++) s += arr[i];
    return s;
  }

  function buildXtek(raw, w, h) {
    const rle = rleHalf(raw, 0).concat(rleHalf(raw, 1));
    const flag = rle.length <= raw.length ? 1 : 0;
    const body = flag ? rle : Array.from(raw);
    const head = [0x58, 0x54, 0x45, 0x4b, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0];
    const imgHead = [0, 0, 0, 0, 0, 0, 0, 0, ...u32(w), ...u32(h), flag, ...u32(body.length)];
    const buf = new Uint8Array(head.length + imgHead.length + body.length);
    buf.set(head, 0);
    buf.set(imgHead, head.length);
    buf.set(body, head.length + imgHead.length);
    buf.set(u32(buf.length), 8);
    buf.set(u32(head.length), 13);
    buf.set(u32(sum(buf, 12) >>> 0), 4);
    return buf;
  }

  function pages(xtek) {
    const total = Math.ceil(xtek.length / PAGE_PAYLOAD);
    const out = [];
    for (let i = 0; i < total; i++) {
      const chunk = xtek.subarray(i * PAGE_PAYLOAD, (i + 1) * PAGE_PAYLOAD);
      const n = chunk.length + 9;
      const p = new Uint8Array(n);
      p.set([0x58, 0x54, 0x45, 2, (n >> 8) & 255, n & 255, 0, total, i], 0);
      p.set(chunk, 9);
      p[6] = sum(p, 7) & 255;
      out.push(p);
    }
    return out;
  }

  function command(cmd, params) {
    params = params || [];
    const c = new Uint8Array(7 + params.length);
    c.set([0x58, 0x54, 0x45, 1, c.length, 0, cmd & 255, ...params.map(function (p) { return p & 255; })]);
    c[5] = sum(c, 6) & 255;
    return c;
  }

  function payload(rgba, w, h) {
    const xtek = buildXtek(packTwoBit(toCodes(rgba, w, h), w, h), w, h);
    return { xtek: xtek, pages: pages(xtek) };
  }

  const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  // Datos de fabricante "XR" (0x5258). El paquete largo de 18 bytes termina con el número fijo
  // del tag (p. ej. 4CE100000580); los 12 bytes de antes cambian (pila, versión), así que se ignoran.
  const COMPANY = 0x5258;

  function idFilter(tagId) {
    const id = (tagId || '').replace(/[^0-9a-f]/gi, '');
    if (id.length !== 12) return null;
    const prefix = new Uint8Array(18), mask = new Uint8Array(18);
    for (let i = 0; i < 6; i++) {
      prefix[12 + i] = parseInt(id.substr(i * 2, 2), 16);
      mask[12 + i] = 0xff;
    }
    return { manufacturerData: [{ companyIdentifier: COMPANY, dataPrefix: prefix, mask: mask }] };
  }

  /** Abre la lista de Bluetooth; hay que llamarlo directo desde el toque del usuario.
   *  Con tagId solo aparece ese tag; si el navegador no sabe filtrar así, muestra los tags "MS01". */
  function requestTag(tagId) {
    const f = idFilter(tagId);
    const opts = function (filters) {
      return filters ? { filters: filters, optionalServices: [SERVICE] }
                     : { acceptAllDevices: true, optionalServices: [SERVICE] };
    };
    // Bluefy (iPhone) acepta el filtro por datos de fabricante pero no encuentra nada con él:
    // ahí se busca por nombre y se elige el tag en la lista.
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    // ?todos=1 en la dirección: lista todos los aparatos (diagnóstico).
    if (/[?&]todos=1/.test(location.search)) return navigator.bluetooth.requestDevice(opts(null));
    if (!f || ios) return navigator.bluetooth.requestDevice(opts([{ name: 'MS01' }]));
    return navigator.bluetooth.requestDevice(opts([f])).catch(function (e) {
      // TypeError = el navegador no entiende el filtro por datos de fabricante.
      if (e && e.name === 'TypeError') return navigator.bluetooth.requestDevice(opts([{ name: 'MS01' }]));
      throw e;
    });
  }

  /** Le manda la imagen al tag (debe estar despierto). Si se corta, reintenta mientras siga despierto. */
  async function send(rgba, w, h, log, device) {
    log = log || function () {};
    const t0 = Date.now();
    const say = function (t) { log(t + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)'); };
    if (!device) device = await requestTag();
    let ultimo;
    for (let intento = 1; intento <= 3; intento++) {
      try {
        return await sendOnce(rgba, w, h, say, device, intento);
      } catch (e) {
        ultimo = e;
        say('Falló el intento ' + intento + ': ' + (e.message || e));
        await sleep(600);
      }
    }
    throw ultimo;
  }

  async function sendOnce(rgba, w, h, log, device, intento) {
    const { xtek, pages: pageList } = payload(rgba, w, h);
    log((intento > 1 ? 'Reconectando' : 'Conectando') + ' a ' + (device.name || 'tag') + '...');
    const server = await device.gatt.connect();
    let cortado = false;
    const alCortar = function () { cortado = true; };
    device.addEventListener('gattserverdisconnected', alCortar);
    try {
      log('Conectado, preparando...');
      const svc = await server.getPrimaryService(SERVICE);
      const wr = await svc.getCharacteristic(WRITE);
      const nt = await svc.getCharacteristic(NOTIFY);
      const queue = [];
      let waiter = null;
      nt.addEventListener('characteristicvaluechanged', function (ev) {
        const d = new Uint8Array(ev.target.value.buffer.slice(0));
        if (waiter) { const w2 = waiter; waiter = null; w2(d); } else queue.push(d);
      });
      await nt.startNotifications();

      const next = function (ms) {
        if (queue.length) return Promise.resolve(queue.shift());
        return new Promise(function (resolve, reject) {
          const t = setTimeout(function () { waiter = null; reject(new Error('el tag no respondió')); }, ms);
          waiter = function (d) { clearTimeout(t); resolve(d); };
        });
      };
      const write = function (bytes) {
        if (cortado) throw new Error('el tag se desconectó');
        return wr.writeValueWithoutResponse ? wr.writeValueWithoutResponse(bytes) : wr.writeValue(bytes);
      };
      const ask = async function (cmd, ms) {
        for (let k = 0; k < 40; k++) {
          await write(cmd);
          let r;
          do { r = await next(ms || 15000); } while (!(r.length > 6 && r[6] === cmd[6]));
          if (r.length > 7 && r[7] === BUSY) { if (log) log('El tag dice: ocupado'); await sleep(800); continue; }
          return r;
        }
        throw new Error('el tag sigue ocupado');
      };
      // iOS negocia un MTU de ~185; 180 bytes por escritura es seguro.
      // Si un pedazo es más grande de lo que acepta la conexión, iOS lo corta sin avisar y la
      // imagen llega dañada (el tag dice "ok" pero no dibuja). ?chunk=N en la dirección para probar.
      const m = /[?&]chunk=(\d+)/.exec(location.search);
      const CHUNK = m ? Math.max(20, Math.min(240, +m[1])) : 180;
      const PAUSA = CHUNK <= 20 ? 6 : 20;
      log('Pedazos de ' + CHUNK + ' bytes');
      const writePages = async function (idx) {
        let n = 0;
        for (const i of idx) {
          const p = pageList[i];
          for (let k = 0; k < p.length; k += CHUNK) {
            // slice() = copia propia: Bluefy manda el búfer entero de una vista subarray().
            await write(p.slice(k, k + CHUNK));
            await sleep(PAUSA);  // iPhone: sin pausa se satura y se corta la conexión
          }
          n++;
          log('Enviando imagen ' + Math.round(100 * n / idx.length) + '%');
        }
        await sleep(300);
      };

      log('Borrando memoria del tag...');
      let r = await ask(command(1, u32(xtek.length)));
      if (r.length > 7 && r[7] !== 0 && r[7] !== 255) throw new Error('el tag rechazó la imagen (' + r[7] + ')');
      await sleep(200);

      let todo = pageList.map(function (_, i) { return i; });
      for (let ronda = 0; ronda < 4; ronda++) {
        await writePages(todo);
        log('Pidiendo al tag que dibuje...');
        r = await ask(command(4, [0]), 30000);
        log('Respuesta del tag: ' + Array.from(r.slice(0, 12), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(' '));
        if (r.length <= 7 || r[7] === 0 || r[7] === 255) {
          log('¡Listo! El tag está dibujando la pantalla.');
          return device;
        }
        const faltan = [];
        for (let i = 0; i < pageList.length; i++) {
          const byte = r[8 + (i >> 3)];
          if (byte !== undefined && ((byte >> (7 - (i % 8))) & 1) === 0) faltan.push(i);
        }
        if (!faltan.length) throw new Error('respuesta inesperada del tag');
        todo = faltan;
        log('Reenviando partes que faltaron...');
      }
      throw new Error('el tag no aceptó la imagen');
    } finally {
      device.removeEventListener('gattserverdisconnected', alCortar);
      try { server.disconnect(); } catch (e) { /* ya desconectado */ }
    }
  }

  const api = { VERSION: 'protocolo 7', SERVICE, PALETTE, idFilter, toCodes, packTwoBit, buildXtek, pages, command, payload, requestTag, send };
  if (typeof module !== 'undefined') module.exports = api; else global.InkTag = api;
})(this);
