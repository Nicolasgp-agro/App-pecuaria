/* Hato Claro — app para fincas lecheras.
   Todo se guarda en el celular (IndexedDB) y funciona sin señal. */
(function () {
"use strict";

const APP_VERSION = "2.10.10";
const GEST = 283, SECADO = 60, ESPERA = 45;
const COLS = ["animales", "eventos", "entregas", "calidad", "liquidaciones", "gastos", "potreros", "ocupaciones", "config", "fotos"];
const S = { animales: [], eventos: [], entregas: [], calidad: [], liquidaciones: [], gastos: [], potreros: [], ocupaciones: [], config: [] };
const CONFIG_LOCAL = ["mercado", "avisos", "avisosVistos", "nube"]; // nunca se sincronizan
let vista = "inicio", subHato = "animales", filtroHato = "", buscaHato = "", memOnly = false, instalarEvt = null;

/* ---------- utilidades ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const hoy = () => iso(new Date());
const D = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const add = (s, n) => { const d = D(s); d.setDate(d.getDate() + n); return iso(d); };
const diff = (a, b) => Math.round((D(a) - D(b)) / 864e5);
const MES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const fmt = (s) => { if (!s) return "–"; const d = D(s); return d.getDate() + " " + MES[d.getMonth()] + (d.getFullYear() !== new Date().getFullYear() ? " " + d.getFullYear() : ""); };
const nf = (n, dec = 0) => n == null || isNaN(n) ? "–" : Number(n).toLocaleString("es-CO", { minimumFractionDigits: dec, maximumFractionDigits: dec });
const pesos = (n) => n == null || isNaN(n) ? "–" : (n < -0.5 ? "−$" : "$") + Math.abs(Math.round(n)).toLocaleString("es-CO");
const pn = (v) => { if (v == null) return null; const n = parseFloat(String(v).replace(/\s/g, "").replace(",", ".")); return isNaN(n) ? null : n; };
const pint = (v) => { if (v == null || String(v).trim() === "") return null; const n = parseInt(String(v).replace(/[.\s]/g, ""), 10); return isNaN(n) ? null : n; };
const slug = (s) => String(s).trim().toUpperCase().replace(/[^A-Z0-9-]/g, "-");
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const porArete = (a, b) => a.arete.localeCompare(b.arete, "es", { numeric: true });

const TIPOS = {
  parto: "Parto", servicio: "Monta / inseminación", prenez: "Preñez confirmada", vacia: "Diagnóstico: vacía",
  celo: "Celo observado", secado: "Secado", tratamiento: "Tratamiento", vacuna: "Vacuna / desparasitación", obs: "Observación", peso: "Pesaje", leche: "Control lechero", movimiento: "Cambio de hato", venta: "Venta", salud: "Revisión de síntomas"
};
const ESTADOS = { lactancia: "En ordeño", seca: "Seca", novilla: "Novilla", ternera: "Ternera/o", ceba: "Levante / ceba", toro: "Toro", vendida: "Vendida / descarte" };
const OBS = ["Bajó la leche", "Ubre caliente o hinchada", "Leche con grumos", "Cojea", "No come bien", "Celo", "Otra"];
const OBS_MASTITIS = ["Bajó la leche", "Ubre caliente o hinchada", "Leche con grumos"];
const NIVELES = { alta: 3, media: 2, baja: 1 };

/* ---------- almacenamiento (IndexedDB) ---------- */
let idb = null;
function abrirDB() {
  return new Promise((res, rej) => {
    if (!("indexedDB" in window)) return rej(new Error("sin indexedDB"));
    const r = indexedDB.open("hato-claro", 4);
    r.onupgradeneeded = () => { const db = r.result; [...COLS, "cola"].forEach((c) => { if (!db.objectStoreNames.contains(c)) db.createObjectStore(c, { keyPath: "id" }); }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function tx(col, mode, fn) {
  return new Promise((res, rej) => {
    const t = idb.transaction(col, mode); const st = t.objectStore(col); const out = fn(st);
    t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error);
  });
}
async function cargar() {
  try {
    idb = await abrirDB();
    for (const c of COLS) S[c] = (await tx(c, "readonly", (st) => st.getAll())) || [];
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) { memOnly = true; }
}
const sincroniza = (col, id) => !(col === "config" && CONFIG_LOCAL.includes(id));
async function encolar(col, id, borrado) {
  if (memOnly || !nubeActiva() || !sincroniza(col, id)) return;
  await tx("cola", "readwrite", (st) => st.put({ id: col + "|" + id, col, docId: id, borrado: !!borrado }));
  programarSync();
}
async function save(col, obj, opt = {}) {
  if (col === "eventos" && !opt.remoto && !obj.creado) obj = { ...obj, creado: new Date().toISOString() };
  if (col === "eventos" && !opt.remoto && !obj.por) { const yo = quienSoy(); if (yo) obj = { ...obj, por: yo }; }
  const i = S[col].findIndex((x) => x.id === obj.id);
  i >= 0 ? (S[col][i] = obj) : S[col].push(obj);
  if (!memOnly) await tx(col, "readwrite", (st) => st.put(obj));
  if (!opt.remoto) await encolar(col, obj.id, false);
}
async function del(col, id, opt = {}) {
  S[col] = S[col].filter((x) => x.id !== id);
  if (!memOnly) await tx(col, "readwrite", (st) => st.delete(id));
  if (!opt.remoto) await encolar(col, id, true);
}
async function vaciarTodo(conservar = []) {
  for (const c of COLS) {
    const keep = c === "config" ? S.config.filter((x) => conservar.includes(x.id)) : [];
    S[c] = keep;
    if (!memOnly) await tx(c, "readwrite", (st) => { st.clear(); keep.forEach((x) => st.put(x)); });
  }
  if (!memOnly) await tx("cola", "readwrite", (st) => st.clear());
}
const cfg = () => S.config.find((c) => c.id === "finca") || { id: "finca", nombre: "", precioLitro: null, comprador: "" };

/* ---------- lógica del hato ---------- */
const evDe = (a) => S.eventos.filter((e) => e.arete === a).sort((x, y) => (x.fecha < y.fecha ? -1 : 1));
function ciclo(an) {
  const ev = evDe(an.arete);
  const partos = ev.filter((e) => e.tipo === "parto");
  const ultParto = partos.length ? partos[partos.length - 1].fecha : null;
  const post = ev.filter((e) => e.fecha >= (ultParto || "0000"));
  const servicios = post.filter((e) => e.tipo === "servicio");
  const ultServ = servicios.length ? servicios[servicios.length - 1] : null;
  const pren = post.filter((e) => e.tipo === "prenez").pop();
  const vacia = post.filter((e) => e.tipo === "vacia").pop();
  let prenada = false, servPren = null;
  if (pren && (!vacia || vacia.fecha < pren.fecha)) {
    prenada = true;
    if (pren.meses) { const est = add(pren.fecha, -Math.round(pren.meses * 30.4)); const real = servicios.filter((s) => Math.abs(diff(s.fecha, est)) <= 21).pop(); servPren = real ? real.fecha : est; }
    else { const previo = servicios.filter((s) => s.fecha <= pren.fecha).pop(); servPren = previo ? previo.fecha : null; }
  }
  const fpp = prenada && servPren ? add(servPren, GEST) : null;
  const del_ = ultParto && an.estado === "lactancia" ? diff(hoy(), ultParto) : null;
  const dAbiertos = ultParto ? (prenada && servPren ? diff(servPren, ultParto) : diff(hoy(), ultParto)) : null;
  return { ultParto, ultServ, prenada, servPren, fpp, del: del_, dAbiertos, nPartos: partos.length + (an.partosPrevios || 0), nServ: servicios.length };
}
function retiro(arete) {
  const h = hoy();
  return S.eventos.filter((e) => e.arete === arete && e.tipo === "tratamiento" && e.retiroHasta && e.retiroHasta >= h)
    .sort((a, b) => (a.retiroHasta < b.retiroHasta ? 1 : -1))[0] || null;
}
function entregasOrden() { return [...S.entregas].sort((a, b) => (a.fecha < b.fecha ? -1 : 1)); }
function resumenLeche() {
  const e = entregasOrden().filter((x) => x.fecha <= hoy());
  const ult = e[e.length - 1] || null;
  const previos = ult ? e.filter((x) => x.fecha < ult.fecha && x.fecha >= add(ult.fecha, -7)) : [];
  const prom7 = previos.length ? previos.reduce((s, x) => s + x.litros, 0) / previos.length : null;
  const mes = hoy().slice(0, 7);
  const delMes = e.filter((x) => x.fecha.startsWith(mes));
  const totMes = delMes.reduce((s, x) => s + x.litros, 0);
  const fin = ult ? ult.fecha : hoy();
  const sem = e.filter((x) => x.fecha > add(fin, -7) && x.fecha <= fin);
  const litrosDia = sem.length ? sem.reduce((s, x) => s + x.litros, 0) / 7 : null;
  return { ult, prom7, totMes, diasMes: delMes.length, litrosDia };
}
function alertas() {
  const out = [], h = hoy();
  for (const an of S.animales) {
    if (an.estado === "vendida" || !enSel(an)) continue;
    const nom = `<span class="quien">${esc(an.arete)}${an.nombre ? " · " + esc(an.nombre) : ""}</span>`;
    const r = retiro(an.arete);
    if (r) out.push({ k: "bad", o: 0, h: `${nom}<span>No entregar su leche hasta el ${fmt(r.retiroHasta)} inclusive${r.producto ? " (" + esc(r.producto) + ")" : ""}. Ordéñela aparte.</span>` });
    const obsR = S.eventos.filter((e) => e.arete === an.arete && e.tipo === "obs" && diff(h, e.fecha) <= 3 && OBS_MASTITIS.includes(e.obs));
    if (obsR.length && !r) out.push({ k: "bad", o: 1, h: `${nom}<span>${esc(obsR[obsR.length - 1].obs)} (${fmt(obsR[obsR.length - 1].fecha)}). Revise si hay mastitis: prueba de CMT o el veterinario.</span>` });
    if (["toro", "ternera"].includes(an.estado)) continue;
    const c = ciclo(an);
    if (c.fpp) {
      const f = diff(c.fpp, h);
      if (f < 0) out.push({ k: "bad", o: 2, h: `${nom}<span>Pasó la fecha probable de parto (${fmt(c.fpp)}). Revísela y registre el parto.</span>` });
      else if (f <= 21) out.push({ k: "info", o: 3, h: `${nom}<span>Parto probable en ${f} días (${fmt(c.fpp)}).</span>` });
      if (an.estado === "lactancia" && f <= SECADO && f >= 0) out.push({ k: "", o: 4, h: `${nom}<span>Toca secarla: faltan ${f} días para el parto.</span>` });
    } else if (an.estado === "lactancia" && c.ultParto) {
      const del_ = diff(h, c.ultParto);
      const vac = S.eventos.filter((e) => e.arete === an.arete && e.tipo === "vacia" && c.ultServ && e.fecha >= c.ultServ.fecha).pop();
      if (vac) out.push({ k: "", o: 5, h: `${nom}<span>Diagnosticada vacía el ${fmt(vac.fecha)}. Esté pendiente del celo para volver a servirla.</span>` });
      else if (c.ultServ && c.ultServ.fecha > c.ultParto) {
        const ds = diff(h, c.ultServ.fecha);
        if (ds >= 18 && ds <= 24) out.push({ k: "info", o: 5, h: `${nom}<span>Servida hace ${ds} días: esté pendiente de si repite celo.</span>` });
        else if (ds >= 35) out.push({ k: "", o: 5, h: `${nom}<span>Servida hace ${ds} días sin diagnóstico: programe palpación o ecografía.</span>` });
      } else if (del_ > ESPERA + 15) out.push({ k: del_ > 120 ? "bad" : "", o: 6, h: `${nom}<span>${del_} días en leche y sin servicio registrado.</span>` });
    }
  }
  const L = resumenLeche();
  if (L.ult && L.prom7 && L.ult.litros < L.prom7 * 0.9) {
    const p = Math.round((1 - L.ult.litros / L.prom7) * 100);
    out.push({ k: "", o: 7, h: `<span class="quien">Tanque</span><span>El ${fmt(L.ult.fecha)} entregó ${nf(L.ult.litros)} L, ${p}% menos que el promedio de la semana. Revise comida, agua y vacas enfermas.</span>` });
  }
  if (puedeVerPlata()) candidatasDescarte().forEach(({ an, d }) => out.push({ k: "", o: 9, h: `<span class="quien">${esc(an.arete)}${an.nombre ? " · " + esc(an.nombre) : ""} · candidata a descarte</span><span>${esc(capital(d.motivos.join(", ")))}.${d.valor && d.valor.descarte ? ` Como descarte vale cerca de ${pesos(d.valor.descarte.valor)}${d.valor.descarte.tope ? " (tope)" : ""}.` : ""}</span>` }));
  const t = tendenciaGordo();
  if (t && t.pct >= 3 && puedeVerPlata()) out.push({ k: "info", o: 10, h: `<span class="quien">Buen precio del ganado</span><span>El ganado gordo en ${esc(t.reg)} va en ${pesos(t.ult[t.reg])} por kilo, ${nf(t.pct, 1)}% por encima de los últimos 3 meses. Buen momento si piensa vender.</span>` });
  const q = [...S.calidad].sort((a, b) => (a.fecha < b.fecha ? 1 : -1))[0];
  if (q) {
    if (q.ccs > 400000) out.push({ k: "bad", o: 8, h: `<span class="quien">Calidad</span><span>Células somáticas en ${nf(q.ccs)} el ${fmt(q.fecha)}. Señal de mastitis en el hato.</span>` });
    if (q.ufc > 200000) out.push({ k: "bad", o: 8, h: `<span class="quien">Calidad</span><span>Bacterias (UFC) en ${nf(q.ufc)} el ${fmt(q.fecha)}. Revise lavado del equipo y enfriamiento.</span>` });
  }
  out.push(...alertasPotreros(), ...alertasCarne(), ...alertasLevante());
  return out.sort((a, b) => a.o - b.o);
}
function proximos(dias = 30) {
  const h = hoy(), fin = add(h, dias), out = [];
  for (const an of S.animales) {
    if (["vendida", "toro", "ternera"].includes(an.estado)) continue;
    const c = ciclo(an);
    const push = (f, t) => { if (f >= h && f <= fin) out.push({ f, t, an }); };
    if (c.fpp) { push(c.fpp, "Parto probable"); if (an.estado === "lactancia") push(add(c.fpp, -SECADO), "Secar"); }
    else if (c.ultServ && (!c.ultParto || c.ultServ.fecha > c.ultParto)) {
      push(add(c.ultServ.fecha, 21), "Vigilar repetición de celo");
      push(add(c.ultServ.fecha, 40), "Diagnóstico de preñez");
    }
    const r = retiro(an.arete); if (r) push(add(r.retiroHasta, 1), "Vuelve a entregar leche");
  }
  return out.sort((a, b) => (a.f < b.f ? -1 : 1));
}

/* ---------- piezas de interfaz ---------- */
function nivelHTML(n) { const v = NIVELES[n] || 0; return v ? `<span class="nivel" title="Producción ${n}"><i class="${v >= 1 ? "on" : ""}"></i><i class="${v >= 2 ? "on" : ""}"></i><i class="${v >= 3 ? "on" : ""}"></i></span>` : ""; }
function chips(an, c) {
  let h = `<span class="chip ${an.estado === "lactancia" ? "lact" : an.estado === "seca" ? "seca" : ""}">${esc(ESTADOS[an.estado] || an.estado)}</span>`;
  if (c && c.prenada) h += `<span class="chip pren">Preñada</span>`;
  else if (c && an.sexo !== "M" && ["lactancia", "seca", "novilla"].includes(an.estado)) {
    const e = estadoRepro(an, c) || "";
    if (/^Servida/.test(e)) h += `<span class="chip">Servida, sin palpar</span>`;
    else if (an.estado !== "novilla" || /^Vacía/.test(e)) h += `<span class="chip vacia">Vacía</span>`;
  }
  if (retiro(an.arete)) h += `<span class="chip retiro">Leche en retiro</span>`;
  if (an.ejemplo) h += `<span class="chip ej">Ejemplo</span>`;
  return h;
}
// Edad al primer parto: solo si se sabe cuándo nació y el primer parto está registrado en la app
function primerParto(an) {
  if (!an.nacimiento || an.partosPrevios) return null;
  const p = evDe(an.arete).find((e) => e.tipo === "parto"); if (!p) return null;
  const d = diff(p.fecha, an.nacimiento); if (d < 300) return null;
  const m = Math.round(d / 30.4), a = Math.floor(m / 12), r = m % 12;
  return { fecha: p.fecha, meses: m, txt: `${m} meses${a ? ` (${a} ${a === 1 ? "año" : "años"}${r ? " y " + r + (r === 1 ? " mes" : " meses") : ""})` : ""}` };
}
// Intervalos entre partos de una vaca (en días), descartando registros duplicados o muy seguidos
const iepsDe = (arete) => { const p = evDe(arete).filter((e) => e.tipo === "parto"); return p.slice(1).map((x, i) => diff(x.fecha, p[i].fecha)).filter((d) => d >= 240); };
// Indicador del hato: promedio del último intervalo de cada vaca activa
function iepHato(vivos) {
  const ult = vivos.filter((a) => ["lactancia", "seca"].includes(a.estado)).map((a) => iepsDe(a.arete).pop()).filter((d) => d != null);
  return ult.length ? { dias: Math.round(avg(ult)), n: ult.length } : null;
}
function edadPrimerPartoHato(vivos) {
  const l = vivos.map(primerParto).filter(Boolean);
  return l.length ? { meses: Math.round(avg(l.map((x) => x.meses))), n: l.length } : null;
}
function edadTxt(nac) { if (!nac) return "–"; const d = diff(hoy(), nac); return d < 730 ? ((m) => (m === 1 ? "1 mes" : m + " meses"))(Math.max(0, Math.round(d / 30.4))) : (d / 365.25).toFixed(1).replace(".", ",") + " años"; }

/* ---------- vistas ---------- */
function render() {
  const c = cfg();
  $("#fincaNombre").textContent = c.nombre || "Mi finca";
  const tPlata = $('.tabbar [data-v="plata"]'); if (tPlata) tPlata.hidden = !puedeVerPlata();
  if (vista === "plata" && !puedeVerPlata()) vista = "inicio";
  ({ inicio: vInicio, hato: vHato, leche: vLeche, potreros: vPotreros, plata: vPlata, mas: vMas })[vista]();
  clearTimeout(render.t); render.t = setTimeout(() => guardarAvisos().catch(() => {}), 1500);
}
function setVista(v) {
  vista = v;
  $$(".tabbar button").forEach((b) => (b.dataset.v === v ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
  const bm = $("#btnMas"); if (bm) bm.setAttribute("aria-pressed", v === "mas");
  $$(".vista").forEach((s) => (s.hidden = s.id !== "v-" + v));
  render(); window.scrollTo(0, 0);
}

function vInicio() {
  const el = $("#v-inicio");
  if (!S.animales.length && !S.entregas.length) {
    el.innerHTML = `<div class="panel stack">
      <h2>Bienvenido a Hato Claro</h2>
      <p class="muted">Lleve el registro de su hato, la leche que entrega, los partos, servicios y tratamientos. Todo queda guardado en este celular y funciona sin señal.</p>
      <label class="f">Nombre de la finca<input id="wNombre" value="${esc(cfg().nombre)}" placeholder="Ej. Finca La Esperanza" autocomplete="off"></label>
      <button class="btn block" id="wEmpezar" type="button">Empezar con mi finca</button>
      <button class="btn ghost block" id="wPDF" type="button">Empezar cargando la liquidación de Colanta</button>
      <button class="btn ghost block" id="wEjemplo" type="button">Ver primero con datos de ejemplo</button>
    </div>`;
    $("#wEmpezar").onclick = async () => { await save("config", { ...cfg(), nombre: $("#wNombre").value.trim() }); formAnimal(); };
    $("#wPDF").onclick = async () => { if ($("#wNombre").value.trim()) await save("config", { ...cfg(), nombre: $("#wNombre").value.trim() }); pedirPDF(); };
    $("#wEjemplo").onclick = async () => { if ($("#wNombre").value.trim()) await save("config", { ...cfg(), nombre: $("#wNombre").value.trim() }); await cargarEjemplo(); toast("Datos de ejemplo cargados"); render(); };
    return;
  }
  const lact = S.animales.filter((a) => a.estado === "lactancia" && enSel(a));
  const adultas = S.animales.filter((a) => ["lactancia", "seca"].includes(a.estado) && enSel(a));
  const pren = adultas.filter((a) => ciclo(a).prenada);
  const L = resumenLeche();
  const precio = cfg().precioLitro;
  let delta = "";
  if (L.ult && L.prom7) { const p = (L.ult.litros / L.prom7 - 1) * 100; delta = `<span class="delta ${p >= 0 ? "up" : "down"}">${p >= 0 ? "▲" : "▼"} ${nf(Math.abs(p))}% vs. semana</span>`; }
  const al = alertas();
  const entregaHoy = S.entregas.find((e) => e.fecha === hoy());
  el.innerHTML = barraHatos() + panelNovedades() + `
    <div class="kpis">
      <div class="kpi hero"><div><span class="eyebrow">${L.ult ? (L.ult.fecha === hoy() ? "Entregado hoy" : "Última entrega · " + fmt(L.ult.fecha)) : "Leche entregada"}</span><b class="num">${L.ult ? nf(L.ult.litros) + " L" : "–"}</b>${delta}</div>
        ${entregaHoy ? "" : `<button class="btn" id="qEntrega" type="button">Registrar leche de hoy</button>`}</div>
      <div class="kpi"><span class="eyebrow">Vacas en ordeño</span><b>${lact.length}</b><span class="small muted">${L.litrosDia && lact.length ? nf(L.litrosDia / lact.length, 1) + " L por vaca al día" : "&nbsp;"}</span></div>
      <div class="kpi"><span class="eyebrow">Preñadas</span><b>${adultas.length ? Math.round((pren.length / adultas.length) * 100) + "%" : "–"}</b><span class="small muted">${pren.length} de ${adultas.length} vacas</span></div>
      <div class="kpi"><span class="eyebrow">Leche del mes</span><b>${nf(L.totMes)} L</b><span class="small muted">${L.litrosDia ? nf(L.litrosDia) + " L por día" : "&nbsp;"}</span></div>
      ${puedeVerPlata() ? `<div class="kpi"><span class="eyebrow">Ingreso estimado</span><b>${precio ? pesos(L.totMes * precio) : "–"}</b><span class="small muted">${precio ? "a " + pesos(precio) + " por litro" : `<button class="btn ghost sm" id="qPrecio" type="button">Poner precio</button>`}</span></div>` : ""}
    </div>
    <div class="stack">
      <div class="row spread"><h2>Para atender</h2><span class="small muted">${al.length ? al.length + " pendientes" : ""}</span></div>
      <div class="alertas">${al.length ? al.map((a) => `<div class="alerta ${a.k}">${a.h}</div>`).join("") : `<div class="empty">Todo al día. Aquí aparecerán secados, partos próximos, retiros de leche y vacas por revisar.</div>`}</div>
    </div>
    <div class="stack">
      <h2>Registro rápido</h2>
      <div class="acciones">
        <button class="accion" data-q="entrega" type="button"><b>Leche entregada</b><span class="small muted">Litros del día</span></button>
        <button class="accion" data-q="pdf" type="button"><b>Liquidación Colanta</b><span class="small muted">Cargar el PDF</span></button>
        <button class="accion" data-q="obs" type="button"><b>Observación</b><span class="small muted">Bajó leche, ubre, cojera</span></button>
        <button class="accion" data-q="tratamiento" type="button"><b>Tratamiento</b><span class="small muted">Con días de retiro</span></button>
        <button class="accion" data-q="nac" type="button"><b>Nacimiento</b><span class="small muted">Parto y cría</span></button>
        <button class="accion" data-q="servicio" type="button"><b>Servicio</b><span class="small muted">Monta o inseminación</span></button>
        <button class="accion" data-q="palpacion" type="button"><b>Palpación</b><span class="small muted">Cargadas y vacías</span></button>
        <button class="accion" data-q="buscar" type="button"><b>Hoja de vida</b><span class="small muted">Buscar una vaca</span></button>
        <button class="accion" data-q="sintomas" type="button"><b>Animal enfermo</b><span class="small muted">Revisar síntomas</span></button>
        ${puedeVerPlata() ? `<button class="accion" data-q="gasto" type="button"><b>Gasto</b><span class="small muted">Compras y pagos</span></button>` : `<button class="accion" data-q="mover" type="button"><b>Mover ganado</b><span class="small muted">Cambio de potrero</span></button>`}
      </div>
      <button class="btn ghost block" type="button" id="qVoz">🎙 Registrar hablando</button>
    </div>`;
  const q = $("#qEntrega"); if (q) q.onclick = () => formEntrega();
  const qp = $("#qPrecio"); if (qp) qp.onclick = () => setVista("mas");
  const qv = $("#qVoz"); if (qv) qv.onclick = abrirVoz;
  enlazarBarraHatos(el); enlazarNovedades(el);
  $$("[data-q]", el).forEach((b) => (b.onclick = () => abrir(b.dataset.q)));
}
function abrir(q, arete) {
  ({ entrega: () => formEntrega(), obs: () => formObs(arete), tratamiento: () => formEvento("tratamiento", arete), nac: () => formNacimiento(arete),
     servicio: () => formEvento("servicio", arete), prenez: () => formEvento("prenez", arete), evento: () => formEvento("celo", arete),
     animal: () => formAnimal(), calidad: () => formCalidad(), pdf: () => pedirPDF(), secado: () => formEvento("secado", arete), vacuna: () => formEvento("vacuna", arete),
     gasto: () => formGasto(), sintomas: () => formSintomas(arete), mover: () => moverGanado(), potrero: () => formPotrero(), voz: () => abrirVoz(), palpacion: () => formPalpacion(), buscar: () => formBuscar(), control: () => formControlLechero() })[q]();
}

function vHato() {
  const el = $("#v-hato");
  const SUBS = [["animales", "Animales"], ["ciclos", "Ciclos"], ["carne", "Peso"], ["salud", "Salud"], ["registros", "Registros"]];
  el.innerHTML = barraHatos() + `<div class="seg" role="tablist">${SUBS.map(([k, v]) => `<button type="button" role="tab" data-sub="${k}" aria-selected="${subHato === k}">${v}</button>`).join("")}</div><div id="hCont" class="vista"></div>`;
  $$("[data-sub]", el).forEach((b) => (b.onclick = () => { subHato = b.dataset.sub; vHato(); }));
  enlazarBarraHatos(el);
  const cont = $("#hCont", el);
  if (subHato === "ciclos") return vCiclos(cont);
  if (subHato === "salud") return vSalud(cont);
  if (subHato === "carne") return vPeso(cont);
  if (subHato === "registros") return vRegistros(cont);
  const plata = puedeVerPlata(), h = hoy(), vivos = S.animales.filter((a) => a.estado !== "vendida" && enSel(a)), fuera = S.animales.filter(fueraDeSel);
  const info = new Map(vivos.map((a) => [a.arete, { c: ciclo(a), v: null }]));
  const ESP = {
    prenadas: ["Preñadas", (a, x) => x.c.prenada],
    porpalpar: ["Por palpar", (a, x) => !x.c.prenada && a.sexo !== "M" && x.c.ultServ && (!x.c.ultParto || x.c.ultServ.fecha > x.c.ultParto) && diff(h, x.c.ultServ.fecha) >= 35 && /sin palpar/.test(estadoRepro(a, x.c) || "")],
    vacias: ["Vacías por servir", (a, x) => { const e = estadoRepro(a, x.c) || ""; return /^Vacía/.test(e) || (/^Sin servicio/.test(e) && ["lactancia", "seca"].includes(a.estado) && (!x.c.ultParto || diff(h, x.c.ultParto) > ESPERA)); }],
    partos: ["Paren en 30 días", (a, x) => x.c.fpp && diff(x.c.fpp, h) <= 30],
    secar: ["Por secar", (a, x) => a.estado === "lactancia" && x.c.fpp && diff(x.c.fpp, h) <= SECADO],
    retiro: ["Leche en retiro", (a) => !!retiro(a.arete)],
  };
  const EST = [["lactancia", "En ordeño"], ["seca", "Secas"], ["novilla", "Novillas"], ["ternera", "Terneras/os"], ["ceba", "Ceba"], ["toro", "Toros"]];
  const grupo = (f) => vivos.filter((a) => f(a, info.get(a.arete)));
  const suma = (l) => l.reduce((t, a) => t + ((info.get(a.arete).v || {}).valor || 0), 0);
  const tile = (k, label, l, extra) => `<button type="button" class="tile" data-f="${k}" aria-pressed="${filtroHato === k}"><b>${l.length}</b><span>${label}</span>${extra ? `<small>${extra}</small>` : ""}</button>`;
  const adultas = vivos.filter((a) => ["lactancia", "seca"].includes(a.estado)).length;
  const nVend = S.animales.length - vivos.length;
  cont.innerHTML = `
    <div class="row spread"><div><h2>${hatoValido() ? esc(nombreHato(hatoSel)) : "Hato"} · ${vivos.length} ${vivos.length === 1 ? "animal" : "animales"}</h2>${hatosLista().length ? `<button class="btn ghost sm" type="button" id="hMover" style="margin-top:4px">Mover animales</button>` : `<button class="btn ghost sm" type="button" id="hHatos" style="margin-top:4px">¿Varios hatos o lotes?</button>`}</div><button class="btn sm" id="hNuevo" type="button">+ Nueva res</button></div>
    ${vivos.length ? `<div class="stack" style="gap:6px"><span class="eyebrow">Por estado</span><div class="tablero">${EST.map(([k, v]) => { const l = vivos.filter((a) => a.estado === k); return l.length || ["lactancia", "seca"].includes(k) ? tile(k, v, l, vivos.length ? Math.round((l.length / vivos.length) * 100) + "% del hato" : "") : ""; }).join("")}</div></div>
    <div class="stack" style="gap:6px"><span class="eyebrow">Reproducción</span><div class="tablero">${Object.entries(ESP).map(([k, [v, f]]) => { const l = grupo(f); return tile("@" + k, v, l, k === "prenadas" && adultas ? Math.round((l.length / adultas) * 100) + "% de vacas" : ""); }).join("")}${fuera.length ? tile("@fuera", "De este hato, en otro lugar", fuera, "") : ""}</div></div>
    ${(() => { const iep = iepHato(vivos), ep = edadPrimerPartoHato(vivos); return iep || ep ? `<div class="stack" style="gap:6px"><span class="eyebrow">Indicadores</span><div class="tablero">
      ${iep ? `<div class="tile" style="cursor:default"><b>${iep.dias}<span style="font-size:.9rem;font-weight:600"> días</span></b><span>Intervalo entre partos</span><small>${nf(iep.dias / 30.4, 1)} meses · promedio de ${iep.n} ${iep.n === 1 ? "vaca" : "vacas"} (su último intervalo)</small></div>` : ""}
      ${ep ? `<div class="tile" style="cursor:default"><b>${ep.meses}<span style="font-size:.9rem;font-weight:600"> meses</span></b><span>Edad al primer parto</span><small>promedio de ${ep.n} ${ep.n === 1 ? "vaca" : "vacas"}</small></div>` : ""}
    </div></div>` : ""; })()}
` : ""}
    <div class="row" style="gap:8px;flex-wrap:nowrap"><input type="search" id="hBusca" placeholder="Buscar por número o nombre" value="${esc(buscaHato)}" autocomplete="off" aria-label="Buscar animal" style="flex:1">${window.SpeechRecognition || window.webkitSpeechRecognition ? `<button class="btn ghost" type="button" id="hMic" aria-label="Buscar hablando" style="flex:none">🎙</button>` : ""}</div>
    <div class="row spread"><b id="hTit"></b><span class="row" style="gap:6px">${filtroHato ? `<button class="btn ghost sm" type="button" data-f="">Ver todos</button>` : ""}${nVend && filtroHato !== "vendida" ? `<button class="btn ghost sm" type="button" data-f="vendida">Ya no están (${nVend})</button>` : ""}</span></div>
    <div class="lista" id="hLista"></div>`;
  const pintarLista = () => {
    const t = buscaHato.trim().toLowerCase();
    const esp = filtroHato.startsWith("@") ? (filtroHato === "@fuera" ? ["De este hato, en otro lugar", fueraDeSel] : ESP[filtroHato.slice(1)]) : null;
    const enGrupo = (a) => (filtroHato === "@fuera" ? fueraDeSel(a) : enSel(a) && (esp ? a.estado !== "vendida" && esp[1](a, info.get(a.arete) || { c: ciclo(a) }) : filtroHato ? a.estado === filtroHato : a.estado !== "vendida"));
    const lista = S.animales.filter((a) => enGrupo(a) && (!t || a.arete.toLowerCase().includes(t) || (a.nombre || "").toLowerCase().includes(t))).sort(porArete);
    const tit = $("#hTit", cont); if (tit) tit.textContent = `${esp ? esp[0] : filtroHato ? (filtroHato === "vendida" ? "Ya no están (vendidas o descarte)" : ESTADOS[filtroHato]) : "Todos los animales"} · ${lista.length}`;
    $("#hLista", cont).innerHTML = lista.length ? lista.map((an) => {
      const c = ciclo(an);
      let f2, f3;
      if (an.estado === "lactancia") { f2 = c.prenada ? ["Días en leche", c.del ?? "–"] : ["Último parto", c.ultParto ? fmt(c.ultParto) : "–"]; f3 = c.fpp ? ["Parto probable", fmt(c.fpp)] : ["Días abiertos", c.dAbiertos ?? "–"]; }
      else if (c.fpp) { f2 = ["Parto probable", fmt(c.fpp)]; f3 = ["Partos", c.nPartos]; }
      else { f2 = ["Partos", c.nPartos]; f3 = ["Raza", an.raza || "–"]; }
      return `<button class="card" type="button" data-a="${esc(an.arete)}">
        <div class="row" style="gap:12px;align-items:center;flex-wrap:nowrap">${miniFoto(an)}<div class="stack" style="gap:6px;flex:1;min-width:0">
        <div class="row spread" style="flex-wrap:nowrap"><div class="row" style="gap:8px;min-width:0"><span class="tag">${esc(an.arete)}</span><h3 style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(nombreVisible(an))}</h3>${nivelHTML(an.nivel)}</div><span class="small muted">${an.sexo === "M" ? "Macho" : "Hembra"}</span></div>
        <div>${chips(an, c)}${hatosLista().length && (!hatoValido() || an.lugar) ? `<span class="small muted">${esc(textoHato(an))}</span>` : ""}</div></div></div>
        <div class="facts small muted"><div>Edad<b>${edadTxt(an.nacimiento)}</b></div><div>${f2[0]}<b>${esc(f2[1])}</b></div><div>${f3[0]}<b>${esc(f3[1])}</b></div></div>
      </button>`;
    }).join("") : `<div class="empty">${t ? "Ningún animal coincide con la búsqueda." : `No hay animales ${filtroHato ? "en este grupo" : "todavía"}.<button class="btn" type="button" id="hNuevo2">Agregar la primera res</button>`}</div>`;
    $$("#hLista .card", cont).forEach((b) => (b.onclick = () => detalle(b.dataset.a)));
    const n2 = $("#hNuevo2", cont); if (n2) n2.onclick = () => formAnimal();
  };
  pintarLista();
  $("#hBusca", cont).oninput = (e) => { buscaHato = e.target.value; pintarLista(); };
  const hm = $("#hMic", cont); if (hm) hm.onclick = () => escuchar(hm, (txt) => { const ar = buscarAnimalDicho(txt); if (ar) return hojaVida(ar); buscaHato = txt.replace(/\D+/g, " ").trim().split(" ")[0] || txt; $("#hBusca", cont).value = buscaHato; pintarLista(); });
  $("#hNuevo", cont).onclick = () => formAnimal();
  const hmv = $("#hMover", cont); if (hmv) hmv.onclick = () => formMover();
  const hh = $("#hHatos", cont); if (hh) hh.onclick = formHatos;
  const hp = $("#hPrecios", cont); if (hp) hp.onclick = formPrecios;
  $$("[data-f]", cont).forEach((b) => (b.onclick = () => { filtroHato = filtroHato === b.dataset.f ? "" : b.dataset.f; vHato(); const l = $("#hTit"); if (l && filtroHato) l.scrollIntoView({ block: "start", behavior: "smooth" }); }));
  $$(".panel .card[data-a]", cont).forEach((b) => (b.onclick = () => detalle(b.dataset.a)));
}

function vLeche() {
  const el = $("#v-leche");
  const L = resumenLeche(); const precio = cfg().precioLitro;
  const dias = []; for (let i = 29; i >= 0; i--) dias.push(add(hoy(), -i));
  const mapa = {}; S.entregas.forEach((e) => (mapa[e.fecha] = e.litros));
  const vals = dias.map((d) => mapa[d] ?? null);
  const max = Math.max(...vals.filter((v) => v != null), 1);
  const step = max > 1000 ? 250 : max > 400 ? 100 : max > 150 ? 50 : max > 60 ? 20 : 10;
  const top = Math.ceil(max / step) * step;
  const W = 640, H = 210, Lm = 44, B = 26, T = 10, R = 8, bw = (W - Lm - R) / 30;
  let svg = "";
  for (let v = 0; v <= top; v += step) { const y = T + (H - T - B) * (1 - v / top); svg += `<line x1="${Lm}" x2="${W - R}" y1="${y}" y2="${y}" stroke="var(--line)"/><text x="${Lm - 6}" y="${y + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${v}</text>`; }
  vals.forEach((v, i) => {
    const x = Lm + i * bw + bw * 0.15;
    if (v != null) { const h = (H - T - B) * (v / top); svg += `<rect x="${x}" y="${H - B - h}" width="${bw * 0.7}" height="${h}" rx="2" fill="${i === 29 ? "var(--brand)" : "var(--milk)"}"><title>${fmt(dias[i])}: ${nf(v)} L</title></rect>`; }
    if (i % 5 === 4 || i === 29) svg += `<text x="${x + bw * 0.35}" y="${H - 8}" text-anchor="middle" font-size="10.5" fill="var(--muted)">${D(dias[i]).getDate()}/${D(dias[i]).getMonth() + 1}</text>`;
  });
  const rec = entregasOrden().reverse().slice(0, 15);
  const q = [...S.calidad].sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
  const u = q[0];
  const liqs = [...S.liquidaciones].sort((a, b) => (a.hasta < b.hasta ? 1 : -1));
  const lq = liqs[0];
  const bar = (v, lo, hi, color) => `<div class="qbar"><i style="width:${Math.max(4, Math.min(100, ((v - lo) / (hi - lo)) * 100))}%;background:var(${color})"></i></div>`;
  const param = (nombre, v, unidad, dec, lo, hi, color) => v == null ? "" : `<div>${nombre} <b class="num">${nf(v, dec)}${unidad}</b>${bar(v, lo, hi, color)}</div>`;
  const conc = lq && lq.compras ? lq.compras.find((c) => /CONCENTRADO/i.test(c.grupo) && c.valor) : null;
  const hayGP = q.some((r) => r.grasa != null || r.proteina != null);
  el.innerHTML = `
    <div class="row spread"><h2>Leche entregada</h2><button class="btn sm" id="lNueva" type="button">+ Registrar</button></div>
    ${puedeVerPlata() ? `<button class="btn ghost block" id="lPDF" type="button">Cargar liquidación de Colanta (PDF)</button>` : ""}
    <button class="btn ghost block" id="lControl" type="button">Control lechero (litros por vaca)</button>
    <div class="kpis">
      <div class="kpi"><span class="eyebrow">Este mes</span><b>${nf(L.totMes)} L</b><span class="small muted">${L.litrosDia ? nf(L.litrosDia) + " L por día" : "&nbsp;"}</span></div>
      ${puedeVerPlata() ? `<div class="kpi"><span class="eyebrow">Ingreso estimado</span><b>${precio ? pesos(L.totMes * precio) : "–"}</b><span class="small muted">${precio ? "a " + pesos(precio) + "/L" : "Ponga el precio en Más"}</span></div>` : ""}
    </div>
    ${lq && puedeVerPlata() ? `<div class="panel stack">
      <div class="row spread"><h3>Liquidación semana ${lq.semana ?? ""}</h3><span class="small muted">${fmt(lq.desde)} al ${fmt(lq.hasta)}</span></div>
      <div class="kpis">
        <div class="kpi"><span class="eyebrow">Litros</span><b>${nf(lq.litros)}</b><span class="small muted">${nf(lq.litros / 7)} L por día</span></div>
        <div class="kpi"><span class="eyebrow">Neto a pagar</span><b>${pesos(lq.neto)}</b><span class="small muted">pago ${fmt(lq.fechaLiquidacion)}</span></div>
      </div>
      <div class="tablewrap"><table>
        <tr><th>Concepto</th><th class="r">$ por litro</th><th class="r">Total</th></tr>
        ${lq.precioBase != null ? `<tr><td>Precio base por sólidos</td><td class="r">${pesos(lq.precioBase)}</td><td class="r">${pesos(lq.ingresoBase)}</td></tr>` : ""}
        ${(lq.bonificaciones || []).map((b) => `<tr><td>${esc(capital(b.concepto))}</td><td class="r">+${pesos(b.porLitro)}</td><td class="r">${pesos(b.total)}</td></tr>`).join("")}
        <tr><td><b>Precio por litro</b></td><td class="r"><b>${pesos(lq.precioLitro)}</b></td><td class="r">${pesos(lq.ingresoBruto)}</td></tr>
        ${lq.fleteLitro != null ? `<tr><td>Flete</td><td class="r">−${pesos(lq.fleteLitro)}</td><td class="r">−${pesos(lq.flete)}</td></tr>` : ""}
        <tr><td><b>Pagado por litro</b></td><td class="r"><b>${pesos(lq.precioPagado)}</b></td><td class="r"><b>${pesos(lq.ingresoLeche)}</b></td></tr>
        ${(lq.deducciones || []).map((d) => `<tr><td>${esc(capital(d.concepto))}</td><td></td><td class="r">−${pesos(d.valor)}</td></tr>`).join("")}
        <tr><td><b>Neto a pagar</b></td><td></td><td class="r"><b>${pesos(lq.neto)}</b></td></tr>
      </table></div>
      ${conc ? `<div class="alerta info"><span class="quien">Compras en Agrocolanta esta semana</span><span>Concentrado y sales: ${nf(conc.kg)} kg por ${pesos(conc.valor)}, el ${nf((conc.valor / lq.ingresoLeche) * 100)}% de lo que le pagaron por la leche (${pesos(conc.valor / lq.litros)} por litro). Son compras de la semana, no necesariamente lo que comieron.</span></div>` : ""}
      <button class="btn ghost" type="button" id="lSim">¿Cuánto más le pagarían? Simular</button>
      ${liqs.length > 1 ? `<div><span class="eyebrow">Semanas anteriores</span><div class="tablewrap"><table><tr><th>Semana</th><th class="r">Litros</th><th class="r">$/L pagado</th><th class="r">Neto</th></tr>${liqs.map((x) => `<tr><td>${x.semana ?? ""} · ${fmt(x.hasta)}</td><td class="r">${nf(x.litros)}</td><td class="r">${pesos(x.precioPagado)}</td><td class="r">${pesos(x.neto)}</td></tr>`).join("")}</table></div></div>` : ""}
    </div>` : ""}
    <div class="panel"><div class="row spread"><h3>Últimos 30 días</h3><span class="small muted">litros por día de entrega</span></div>
      <div class="chart">${vals.some((v) => v != null) ? `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Litros entregados por día">${svg}</svg>` : `<div class="empty">Aún no hay entregas en los últimos 30 días.</div>`}</div></div>
    <div class="panel"><h3>Entregas recientes</h3>
      ${rec.length ? `<div class="tablewrap"><table><tr><th>Fecha</th><th class="r">Mañana</th><th class="r">Tarde</th><th class="r">Total</th><th class="r">°C</th><th></th></tr>${rec.map((e) => `<tr><td>${fmt(e.fecha)}${e.fuente === "colanta" ? ' <span class="chip">Colanta</span>' : ""}</td><td class="r">${e.am != null ? nf(e.am) : "–"}</td><td class="r">${e.pm != null ? nf(e.pm) : "–"}</td><td class="r"><b>${nf(e.litros)}</b></td><td class="r">${e.temp != null ? nf(e.temp, 1) : "–"}</td><td><button class="btn ghost sm" type="button" data-e="${e.id}">Editar</button></td></tr>`).join("")}</table></div>` : `<p class="muted small" style="margin-top:8px">Sin entregas registradas.</p>`}
    </div>
    <div class="row spread"><h2>Calidad de la leche</h2><button class="btn ghost sm" id="lCal" type="button">+ Análisis</button></div>
    ${u ? `<div class="panel"><span class="eyebrow">Último análisis · ${u.semana ? "semana " + u.semana + " · " : ""}${fmt(u.fecha)}</span>
      <div class="grid2" style="margin-top:10px">
        ${param("Sólidos totales", u.solidos, " %", 2, 11, 14, "--milk")}
        ${param("Grasa", u.grasa, " %", 2, 2.5, 5, "--milk")}
        ${param("Proteína", u.proteina, " %", 2, 2.5, 4, "--milk")}
        ${param("Células somáticas", u.ccs, "", 0, 0, 800000, u.ccs > 400000 ? "--bad" : "--ok")}
        ${param("Bacterias (UFC)", u.ufc, "", 0, 0, 400000, u.ufc > 200000 ? "--bad" : "--ok")}
        ${param("Urea (MUN)", u.mun, " mg/dl", 1, 0, 25, "--milk")}
      </div></div>
      <div class="panel"><div class="tablewrap"><table><tr><th>Semana</th><th class="r">Sólidos %</th>${hayGP ? '<th class="r">Grasa</th><th class="r">Proteína</th>' : ""}<th class="r">Células</th><th class="r">UFC</th><th class="r">MUN</th></tr>${q.map((r) => `<tr><td>${r.semana ? r.semana + " · " : ""}${fmt(r.fecha)}</td><td class="r">${nf(r.solidos, 2)}</td>${hayGP ? `<td class="r">${nf(r.grasa, 2)}</td><td class="r">${nf(r.proteina, 2)}</td>` : ""}<td class="r" style="color:${r.ccs > 400000 ? "var(--bad)" : "inherit"}">${nf(r.ccs)}</td><td class="r" style="color:${r.ufc > 200000 ? "var(--bad)" : "inherit"}">${nf(r.ufc)}</td><td class="r">${nf(r.mun, 1)}</td></tr>`).join("")}</table></div></div>`
    : `<div class="empty">Cargue la liquidación de Colanta o escriba los resultados del laboratorio.</div>`}
    <p class="small muted">Alertas de calidad: células somáticas sobre 400.000 por mL y bacterias sobre 200.000 UFC por mL. Compárelas con la tabla de pago de su comprador.</p>`;
  $("#lNueva").onclick = () => formEntrega();
  const lp = $("#lPDF"); if (lp) lp.onclick = pedirPDF;
  $("#lControl").onclick = formControlLechero;
  const ls = $("#lSim"); if (ls) ls.onclick = formSimulador;
  $("#lCal").onclick = () => formCalidad();
  $$("[data-e]", el).forEach((b) => (b.onclick = () => formEntrega(S.entregas.find((x) => x.id === b.dataset.e))));
}

const capital = (t) => { const s = String(t || "").toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };

/* ---------- liquidación de Colanta en PDF ---------- */
let pdfLib = null;
function cargarPdfjs() {
  if (pdfLib) return Promise.resolve(pdfLib);
  return new Promise((res, rej) => {
    const sc = document.createElement("script"); sc.src = "vendor/pdf.min.js";
    sc.onload = () => { pdfLib = window.pdfjsLib; pdfLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js"; res(pdfLib); };
    sc.onerror = () => rej(new Error("No se pudo cargar el lector de PDF"));
    document.head.appendChild(sc);
  });
}
function pedirPDF() {
  const inp = document.createElement("input"); inp.type = "file"; inp.accept = "application/pdf,.pdf"; inp.multiple = true;
  inp.onchange = () => leerPDFs([...inp.files]);
  inp.click();
}
async function textoPDF(file) {
  const lib = await cargarPdfjs();
  const tarea = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    const doc = await tarea.promise, pages = [];
    for (let p = 1; p <= doc.numPages; p++) { const pg = await doc.getPage(p); const tc = await pg.getTextContent(); pages.push(tc.items.map((i) => ({ s: i.str, x: i.transform[4], y: i.transform[5] }))); pg.cleanup(); }
    return pages;
  } finally { tarea.destroy(); }
}
async function leerPDFs(files) {
  if (!files.length) return;
  sheet(cab("Leyendo PDF…") + `<p class="muted" id="pdfProg">Preparando ${files.length > 1 ? files.length + " archivos" : "la liquidación"}…</p><div class="qbar"><i id="pdfBar" style="width:0%;background:var(--brand)"></i></div>`);
  const prog = (t, k, n) => { const p = $("#pdfProg"), b = $("#pdfBar"); if (p) p.textContent = t; if (b) b.style.width = Math.round((k / n) * 100) + "%"; };
  const porSemana = new Map(), malos = [];
  for (let k = 0; k < files.length; k++) {
    const f = files[k]; prog(`Leyendo ${k + 1} de ${files.length}: ${f.name}`, k, files.length);
    try { const r = window.parseColanta(await textoPDF(f)); if (r && r.desde) porSemana.set(`${r.anio}-${r.semana ?? r.hasta}`, r); else malos.push(f.name); }
    catch (e) { malos.push(f.name); }
    await new Promise((res) => setTimeout(res, 0));
  }
  const ok = [...porSemana.values()].sort((a, b) => (a.desde < b.desde ? -1 : 1));
  const repetidos = files.length - malos.length - ok.length;
  if (!ok.length) return sheet(cab("No se pudo leer") + `<p>No reconocimos ${malos.length > 1 ? "estos archivos" : "este archivo"} como una liquidación semanal de Colanta.</p><p class="muted small">Si es una foto o un escaneo, todavía no lo podemos leer. Pida el PDF original que envía Colanta.</p>`);
  const reemplaza = ok.reduce((n, r) => n + r.recibos.filter((x) => S.entregas.some((e) => e.fecha === x.fecha && e.fuente !== "colanta")).length, 0);
  const ya = ok.filter((r) => S.liquidaciones.some((l) => l.id === `colanta-${r.anio}-${r.semana ?? r.hasta}`)).length;
  const totL = ok.reduce((s2, r) => s2 + (r.litros || 0), 0), totN = ok.reduce((s2, r) => s2 + (r.liquidacion.neto || 0), 0);
  const detalleHTML = ok.length <= 4 ? ok.map((r) => `<div class="panel stack">
      <h3>Semana ${r.semana ?? ""} · ${fmt(r.desde)} al ${fmt(r.hasta)}</h3>
      <div class="facts small muted"><div>Litros<b>${nf(r.litros)}</b></div><div>Recogidas<b>${r.recibos.length}</b></div><div>Pagado/L<b>${pesos(r.liquidacion.precioPagado)}</b></div>
        <div>Neto<b>${pesos(r.liquidacion.neto)}</b></div><div>Semanas de calidad<b>${r.calidad.length}</b></div><div>Células sem. ${r.calidad.length ? r.calidad[r.calidad.length - 1].semana : ""}<b>${r.calidad.length ? nf(r.calidad[r.calidad.length - 1].ccs) : "–"}</b></div></div>
    </div>`).join("")
    : `<div class="kpis"><div class="kpi"><span class="eyebrow">Semanas</span><b>${ok.length}</b><span class="small muted">${fmt(ok[0].desde)} a ${fmt(ok[ok.length - 1].hasta)}</span></div><div class="kpi"><span class="eyebrow">Litros</span><b>${nf(totL)}</b><span class="small muted">neto ${pesos(totN)}</span></div></div>
      <div class="tablewrap" style="max-height:40vh;overflow-y:auto"><table><tr><th>Semana</th><th class="r">Litros</th><th class="r">$/L</th><th class="r">Neto</th></tr>${ok.map((r) => `<tr><td>${r.semana ?? ""} · ${fmt(r.hasta)}</td><td class="r">${nf(r.litros)}</td><td class="r">${pesos(r.liquidacion.precioPagado)}</td><td class="r">${pesos(r.liquidacion.neto)}</td></tr>`).join("")}</table></div>`;
  sheet(cab("Revise antes de guardar") + detalleHTML +
    (malos.length ? `<p class="small" style="color:var(--bad)">No se pudieron leer ${malos.length}: ${malos.slice(0, 8).map(esc).join(", ")}${malos.length > 8 ? "…" : ""}</p>` : "") +
    (repetidos > 0 ? `<p class="small muted">${repetidos} archivos eran la misma semana repetida; se toma una sola vez.</p>` : "") +
    (ya ? `<p class="small muted">${ya} semanas ya estaban cargadas y se actualizan.</p>` : "") +
    (reemplaza ? `<p class="small muted">${reemplaza} entregas que había escrito a mano se reemplazan por lo que midió Colanta.</p>` : "") +
    `<p class="small muted">No se guardan su nombre, cédula ni correo, solo los datos de la leche.</p>
    <button class="btn" type="button" id="pGuardar">Guardar ${ok.length > 1 ? ok.length + " semanas" : "liquidación"}</button>`,
  (s) => ($("#pGuardar", s).onclick = async () => {
    const btn = $("#pGuardar", s); btn.disabled = true;
    try {
      for (let k = 0; k < ok.length; k++) { btn.textContent = `Guardando ${k + 1} de ${ok.length}…`; await guardarLiquidacion(ok[k]); if (k % 5 === 4) await new Promise((res) => setTimeout(res, 0)); }
      const ult = ok[ok.length - 1], c = cfg();
      await save("config", { ...c, comprador: c.comprador || "Colanta", precioLitro: ult.liquidacion.precioPagado ? Math.round(ult.liquidacion.precioPagado) : c.precioLitro, nombre: c.nombre || capitalPalabras(ult.predio) });
      cerrar(); toast(ok.length > 1 ? `${ok.length} semanas guardadas` : "Liquidación guardada"); setVista("leche");
    } catch (e) { btn.disabled = false; btn.textContent = "Reintentar"; toast("No se pudo guardar todo. Intente de nuevo."); }
  }));
}
const capitalPalabras = (t) => String(t || "").toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase());
async function guardarLiquidacion(r) {
  for (const x of r.recibos) await save("entregas", { id: x.fecha, fecha: x.fecha, am: null, pm: null, litros: x.litros, temp: x.temp, fuente: "colanta", nota: "Recibo Colanta" });
  for (const q of r.calidad) {
    const id = `colanta-${q.fecha}`;
    const viejo = S.calidad.find((c) => c.id === id);
    if (viejo && q.semana !== r.semana) continue; // semanas anteriores: no pisar lo que ya había
    await save("calidad", { id, fuente: "colanta", ...q });
  }
  const L = r.liquidacion;
  await save("liquidaciones", { id: `colanta-${r.anio}-${r.semana ?? r.hasta}`, comprador: "Colanta", semana: r.semana, anio: r.anio, desde: r.desde, hasta: r.hasta, fechaLiquidacion: r.fechaLiquidacion, litros: r.litros,
    precioBase: L.precioBase, ingresoBase: L.ingresoBase, bonificaciones: L.bonificaciones, precioLitro: L.precioLitro, ingresoBruto: L.ingresoBruto, fleteLitro: L.fleteLitro, flete: L.flete,
    precioPagado: L.precioPagado, ingresoLeche: L.ingresoLeche, deducciones: L.deducciones, totalDeducciones: L.totalDeducciones, neto: L.neto, compras: r.compras, stRef: L.stRef ?? null });
  if (r.coords && !cfg().lat) await save("config", { ...cfg(), lat: r.coords.lat, lng: r.coords.lng });
}

function vCiclos(el) {
  const vacas = S.animales.filter((a) => ["lactancia", "seca", "novilla"].includes(a.estado) && enSel(a)).sort(porArete);
  const prox = proximos(30);
  const ev = [...S.eventos].sort((a, b) => (a.fecha < b.fecha ? 1 : -1)).slice(0, 15);
  el.innerHTML = `
    <div class="row" style="gap:8px"><button class="btn" type="button" id="cPalpa" style="flex:1">Palpación</button><button class="btn ghost" type="button" id="cRegs" style="flex:1">Ver registros</button></div>
    <button class="btn ghost block" type="button" id="cPDF">📄 Listado para el veterinario (PDF)</button>
    <div class="panel stack"><h2>Próximos 30 días</h2>
      ${prox.length ? `<div class="tablewrap"><table><tr><th>Fecha</th><th>Qué</th><th>Animal</th></tr>${prox.map((p) => `<tr><td>${fmt(p.f)}<br><span class="small muted">${diff(p.f, hoy()) === 0 ? "hoy" : "en " + diff(p.f, hoy()) + " días"}</span></td><td>${esc(p.t)}</td><td><span class="tag">${esc(p.an.arete)}</span> ${esc(p.an.nombre || "")}</td></tr>`).join("")}</table></div>` : `<p class="muted">Nada programado en el próximo mes.</p>`}
    </div>
    <div class="panel stack"><h2>Ciclo por vaca</h2>
      <p class="small muted">Parto probable a 283 días del servicio con preñez confirmada. Secado 60 días antes del parto.</p>
      ${vacas.length ? `<div class="tablewrap"><table><tr><th>Vaca</th><th>Estado</th><th>Últ. parto</th><th class="r">Días en leche</th><th>Últ. servicio</th><th>Parto prob.</th><th>Secar</th><th class="r">Días abiertos</th></tr>${vacas.map((an) => { const c = ciclo(an); return `<tr><td><span class="tag">${esc(an.arete)}</span> ${esc(an.nombre || "")}</td><td>${c.prenada ? '<span class="chip pren">Preñada</span>' : `<span class="chip">${esc(ESTADOS[an.estado])}</span>`}</td><td>${fmt(c.ultParto)}</td><td class="r">${c.del ?? "–"}</td><td>${c.ultServ ? fmt(c.ultServ.fecha) : "–"}</td><td>${fmt(c.fpp)}</td><td>${c.fpp ? fmt(add(c.fpp, -SECADO)) : "–"}</td><td class="r">${c.dAbiertos ?? "–"}</td></tr>`; }).join("")}</table></div>` : `<p class="muted">Sin vacas ni novillas registradas.</p>`}
    </div>
    <div class="panel stack"><h2>Últimos registros</h2>
      <div class="timeline">${ev.length ? ev.map((e) => `<div><span class="small muted">${fmt(e.fecha)}</span><br><b>${esc(e.tipo === "obs" ? e.obs : TIPOS[e.tipo] || e.tipo)}</b> · <span class="tag">${esc(e.arete)}</span>${e.cria ? ` → cría <span class="tag">${esc(e.cria)}</span>` : ""}${e.producto ? " · " + esc(e.producto) : ""}${e.nota ? ` <span class="muted">— ${esc(e.nota)}</span>` : ""}</div>`).join("") : `<div class="muted">Sin registros todavía.</div>`}</div>
    </div>`;
  $("#cPalpa", el).onclick = formPalpacion;
  $("#cPDF", el).onclick = formListadoPalpa;
  $("#cRegs", el).onclick = () => { subHato = "registros"; vHato(); };
}

function vMas() {
  const el = $("#v-mas"); const c = cfg();
  const nEj = COLS.reduce((s, k) => s + S[k].filter((x) => x.ejemplo).length, 0);
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  el.innerHTML = `
    <div class="panel stack"${puedeVerPlata() ? "" : " hidden"}><h2>Mi finca</h2>
      <form id="fFinca" class="grid2">
        <label class="f full">Nombre de la finca<input id="cNombre" value="${esc(c.nombre)}" autocomplete="off"></label>
        <label class="f">Precio por litro ($)<input id="cPrecio" inputmode="numeric" value="${c.precioLitro ?? ""}" placeholder="Ej. 1850"></label>
        <label class="f">Comprador<input id="cComprador" value="${esc(c.comprador || "")}" placeholder="Ej. Alpina, Colanta…"></label>
        <button class="btn full" type="submit">Guardar</button>
      </form>
    </div>
    ${standalone ? "" : `<div class="panel stack"><h2>Instalar en el celular</h2>
      <p class="muted">Quede con el ícono de Hato Claro en la pantalla y ábrala como cualquier app, aun sin señal.</p>
      ${instalarEvt ? `<button class="btn" id="mInstalar" type="button">Instalar Hato Claro</button>` : ios ? `<p>En iPhone: toque el botón Compartir de Safari y luego <b>Agregar a inicio</b>.</p>` : `<p>En Chrome: toque el menú ⋮ y luego <b>Instalar app</b> o <b>Agregar a la pantalla principal</b>.</p>`}
    </div>`}
    ${panelNube()}
    <div class="panel stack"><h2>Avisos en el celular</h2>
      <p class="muted" id="avEstado">Revisando…</p>
      <div class="row"><button class="btn" id="avActivar" type="button">Activar avisos</button><button class="btn ghost" id="avProbar" type="button" hidden>Probar un aviso</button></div>
    </div>
    <div class="panel stack"${puedeVerPlata() ? "" : " hidden"}><h2>Precios del ganado</h2>
      <p class="muted">${MERCADO ? `Referencia de Fedegán actualizada al ${fmt(MERCADO.actualizado)}. Ponga también lo que le pagan en su zona.` : "Se descargan de Fedegán cuando la app tiene señal."}</p>
      <button class="btn ghost" id="mPrecios" type="button">Ver y ajustar precios</button>
    </div>
    <div class="panel stack"${puedeVerPlata() ? "" : " hidden"}><h2>Sus datos</h2>
      <p class="muted">${nubeActiva() ? "Sus datos están en este celular y en la nube." : "Los datos se guardan solo en este celular. Saque una copia de seguridad cada semana y guárdela en WhatsApp, Drive o el correo."}</p>
      <button class="btn" id="mExcel" type="button">Descargar en Excel</button>
      <button class="btn ghost" id="mBackup" type="button">Guardar copia de seguridad</button>
      <label class="btn ghost" for="mRestore" style="cursor:pointer">Restaurar una copia</label>
      <input type="file" id="mRestore" accept="application/json,.json" hidden>
      ${S.animales.some((x) => x.importado) || S.eventos.some((x) => x.importado) ? `<button class="btn ghost" id="mQuitarCarga" type="button">Quitar los datos cargados</button>` : ""}
      ${memOnly ? `<p class="small" style="color:var(--bad)">Este navegador no permite guardar datos. Lo que registre se perderá al cerrar. Abra Hato Claro en Chrome.</p>` : ""}
    </div>
    <div class="panel stack"><h2>Datos de ejemplo</h2>
      ${nEj ? `<p class="muted">Hay ${nEj} registros de ejemplo mezclados con los suyos.</p><button class="btn ghost" id="mBorrarEj" type="button">Borrar datos de ejemplo</button>` : `<p class="muted">Cargue una finca de ejemplo para ver cómo funciona la app.</p><button class="btn ghost" id="mCargarEj" type="button">Cargar datos de ejemplo</button>`}
    </div>
    <p class="small muted" style="text-align:center">Hato Claro versión ${APP_VERSION}</p>
    ${"serviceWorker" in navigator ? `<button class="btn ghost" type="button" id="mUpd">Buscar actualización</button>` : ""}`;
  const bu = $("#mUpd"); if (bu) bu.onclick = buscarActualizacion;
  $("#fFinca").onsubmit = async (e) => { e.preventDefault(); await save("config", { ...c, nombre: $("#cNombre").value.trim(), precioLitro: pint($("#cPrecio").value), comprador: $("#cComprador").value.trim() }); const nom = $("#cNombre").value.trim(), n = nubeCfg(); if (nubeActiva() && n.rol === "dueno" && nom && nom !== n.fincaNombre) { try { await (await remoto()).renombrar(n.fincaId, nom); await guardarNube({ fincaNombre: nom }); } catch (x) {} } toast("Datos de la finca guardados"); render(); };
  const mi = $("#mInstalar"); if (mi) mi.onclick = async () => { instalarEvt.prompt(); await instalarEvt.userChoice.catch(() => {}); instalarEvt = null; render(); };
  enlazarNube(el);
  estadoAvisos().then((st) => {
    const t = $("#avEstado"); if (!t) return;
    const pr = $("#avProbar"), ac = $("#avActivar");
    if (!st.soporta) { t.textContent = "Este celular o navegador no permite avisos de la app."; ac.hidden = true; return; }
    if (st.permiso === "granted") {
      ac.hidden = !(st.periodico && !st.registrado); pr.hidden = false;
      t.textContent = st.registrado ? "Activados. El celular revisa una o dos veces al día y le avisa de partos, secados, retiros, celos y potreros listos, aunque no abra la app." : st.periodico ? "Permiso dado. Toque Activar avisos para que revise solo cada día." : "Permiso dado, pero este celular solo muestra los avisos cuando abre la app. En Android con la app instalada desde Chrome funcionan sin abrirla.";
    } else if (st.permiso === "denied") { t.textContent = "Los avisos están bloqueados. Actívelos en los ajustes del celular, en Notificaciones de Hato Claro."; ac.hidden = true; }
    else t.textContent = "Reciba en el celular los partos, secados, retiros de leche, celos por vigilar y potreros listos, aunque no abra la app.";
  });
  $("#avActivar").onclick = activarAvisos;
  $("#avProbar").onclick = probarAviso;
  $("#mExcel").onclick = exportarExcel;
  $("#mPrecios").onclick = formPrecios;
  $("#mBackup").onclick = backup;
  $("#mRestore").onchange = (e) => restaurar(e.target.files[0]);
  const qc = $("#mQuitarCarga"); if (qc) qc.onclick = quitarCarga;
  const be = $("#mBorrarEj"); if (be) be.onclick = function () { confirmar(this, "Toque otra vez para borrar los ejemplos", async () => { for (const k of COLS) for (const r of S[k].filter((x) => x.ejemplo)) await del(k, r.id); toast("Ejemplos borrados"); render(); }); };
  const ce = $("#mCargarEj"); if (ce) ce.onclick = async () => { await cargarEjemplo(); toast("Datos de ejemplo cargados"); render(); };
}

/* ---------- hojas y formularios ---------- */
function sheet(html, ready) {
  $("#sheetHost").innerHTML = `<div class="sheet-bg"><div class="sheet" role="dialog" aria-modal="true">${html}</div></div>`;
  const bg = $("#sheetHost .sheet-bg");
  bg.addEventListener("click", (e) => { if (e.target === bg) cerrar(); });
  $$("[data-close]", bg).forEach((b) => (b.onclick = cerrar));
  ready && ready($(".sheet", bg));
}
function cerrar() { $("#sheetHost").innerHTML = ""; }
const cab = (t) => `<div class="row spread"><h2>${t}</h2><button class="btn ghost sm" data-close type="button">Cerrar</button></div>`;
function toast(t) { const el = $("#toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 2400); }
function confirmar(btn, texto, fn) { if (btn.dataset.ok) return fn(); btn.dataset.ok = "1"; btn.className = "btn danger"; btn.textContent = texto; }
async function guardarYcerrar(fn, msg) { try { await fn(); cerrar(); toast(msg); render(); } catch (e) { toast("No se pudo guardar. Intente de nuevo."); } }
const opts = (arr, sel) => arr.sort(porArete).map((a) => `<option value="${esc(a.arete)}"${a.arete === sel ? " selected" : ""}>${esc(a.arete)}${a.nombre ? " · " + esc(a.nombre) : ""}</option>`).join("");
const hembras = () => S.animales.filter((a) => a.sexo !== "M" && !["ternera", "vendida"].includes(a.estado));
const activos = () => S.animales.filter((a) => a.estado !== "vendida");
function faltanAnimales() { sheet(cab("Primero agregue sus animales") + `<p class="muted">Para este registro necesita tener al menos una res en el hato.</p><button class="btn" type="button" id="xA">Agregar una res</button>`, (s) => ($("#xA", s).onclick = () => formAnimal())); }

function menuRegistrar() {
  const items = [["voz", "🎙 Registrar hablando"], ["entrega", "Leche entregada"], ...(puedeVerPlata() ? [["pdf", "Liquidación de Colanta (PDF)"], ["gasto", "Gasto"]] : []), ["sintomas", "Revisar síntomas"], ["mover", "Mover ganado de potrero"], ["palpacion", "Palpación (varias vacas)"], ["control", "Control lechero (por vaca)"], ["buscar", "Hoja de vida de una vaca"], ["obs", "Observación de una vaca"], ["tratamiento", "Tratamiento"], ["nac", "Nacimiento"], ["servicio", "Servicio o inseminación"], ["prenez", "Diagnóstico de preñez"], ["secado", "Secado"], ["vacuna", "Vacuna o desparasitación"], ["calidad", "Análisis de calidad"], ["animal", "Nueva res"]];
  sheet(cab("¿Qué quiere registrar?") + `<div class="acciones">${items.map(([k, v]) => `<button class="accion" type="button" data-go="${k}"><b>${v}</b></button>`).join("")}</div>`,
    (s) => $$("[data-go]", s).forEach((b) => (b.onclick = () => abrir(b.dataset.go))));
}

function formEntrega(e, pre = {}) {
  const x = e || pre;
  sheet(cab(e ? "Editar entrega" : "Leche entregada") + `
    <form id="fL" class="grid2">
      <label class="f full">Fecha<input type="date" id="lF" value="${x.fecha || hoy()}" max="${hoy()}" required></label>
      <label class="f">Mañana (litros)<input class="big" id="lAM" inputmode="decimal" value="${x.am ?? ""}" placeholder="0"></label>
      <label class="f">Tarde (litros)<input class="big" id="lPM" inputmode="decimal" value="${x.pm ?? ""}" placeholder="0"></label>
      <div class="full row spread"><span class="muted">Total del día</span><b class="num" id="lTot" style="font-size:1.4rem">–</b></div>
      <label class="f full">Nota (opcional)<input id="lN" value="${esc(x.nota || "")}" placeholder="Ej. el carro pasó tarde"></label>
      <p class="small muted full">Si entrega una sola vez al día, ponga todo en Mañana. Use lo que mide el comprador o el carrotanque.</p>
      <button class="btn full" type="submit">Guardar</button>
      ${e ? `<button class="btn ghost full" type="button" id="lDel">Eliminar esta entrega</button>` : ""}
    </form>`, (s) => {
    const tot = () => { const a = pn($("#lAM", s).value), b = pn($("#lPM", s).value); $("#lTot", s).textContent = a == null && b == null ? "–" : nf((a || 0) + (b || 0), 1) + " L"; };
    $("#lAM", s).oninput = tot; $("#lPM", s).oninput = tot; tot(); $("#lAM", s).focus();
    $("#fL", s).onsubmit = (ev) => { ev.preventDefault();
      const fecha = $("#lF", s).value, am = pn($("#lAM", s).value), pm = pn($("#lPM", s).value);
      if (am == null && pm == null) return toast("Escriba los litros entregados");
      const ya = S.entregas.find((y) => y.fecha === fecha && (!e || y.id !== e.id));
      guardarYcerrar(async () => { if (e && e.id !== fecha) await del("entregas", e.id); if (ya) await del("entregas", ya.id);
        await save("entregas", { id: fecha, fecha, am, pm, litros: Math.round(((am || 0) + (pm || 0)) * 10) / 10, nota: $("#lN", s).value.trim() }); }, "Entrega guardada");
    };
    const d = $("#lDel", s); if (d) d.onclick = function () { confirmar(this, "Toque otra vez para eliminar", () => guardarYcerrar(() => del("entregas", e.id), "Entrega eliminada")); };
  });
}

function formAnimal(an) {
  const e = an || {};
  sheet(cab(an ? "Editar res" : "Nueva res") + `
    <form id="fA" class="grid2">
      <label class="f">Número o arete<input id="aArete" required value="${esc(e.arete || "")}" autocomplete="off"></label>
      <label class="f">Nombre<input id="aNombre" value="${esc(e.nombre || "")}" autocomplete="off"></label>
      <label class="f">Raza<input id="aRaza" list="razas" value="${esc(e.raza || "")}"><datalist id="razas"><option>Holstein</option><option>Jersey</option><option>Normando</option><option>Ayrshire</option><option>Pardo Suizo</option><option>Gyr</option><option>Girolando</option><option>Cruce</option></datalist></label>
      <label class="f">Sexo<select id="aSexo"><option value="H">Hembra</option><option value="M"${e.sexo === "M" ? " selected" : ""}>Macho</option></select></label>
      <label class="f">Fecha de nacimiento<input type="date" id="aNac" value="${esc(e.nacimiento || "")}" max="${hoy()}"></label>
      <label class="f">Estado<select id="aEstado">${Object.entries(ESTADOS).map(([k, v]) => `<option value="${k}"${(e.estado || "lactancia") === k ? " selected" : ""}>${v}</option>`).join("")}</select></label>
      <label class="f">Madre (número)<input id="aMadre" value="${esc(e.madre || "")}" autocomplete="off"></label>
      <label class="f">Propósito<select id="aProp"><option value="">Según el estado</option><option value="leche"${e.proposito === "leche" ? " selected" : ""}>Leche</option><option value="carne"${e.proposito === "carne" ? " selected" : ""}>Carne</option><option value="doble"${e.proposito === "doble" ? " selected" : ""}>Doble propósito</option></select></label>
      ${hatosLista().length ? `<label class="f">Hato<select id="aHato"><option value="">Sin hato</option>${hatosLista().map((h) => `<option value="${esc(h.id)}"${(e.hato || (an ? "" : hatoValido() ? hatoSel : "")) === h.id ? " selected" : ""}>${esc(h.nombre)}</option>`).join("")}</select></label>` : ""}
      <label class="f">Origen<select id="aOrigen"><option value="nacida">Nacida en la finca</option><option value="comprada"${e.origen === "comprada" ? " selected" : ""}>Comprada</option></select></label>
      <label class="f" id="lParto">Fecha del último parto (si ya parió)<input type="date" id="aParto" max="${hoy()}"></label>
      <label class="f" id="lNPartos">Partos que lleva en total<input id="aNPartos" inputmode="numeric" value="${an ? ciclo(an).nPartos || "" : ""}" placeholder="0"></label>
      <label class="f full">Peso en kg (opcional; también puede medirlo con cinta desde la ficha)<input id="aPeso" inputmode="numeric" value="${e.peso ?? ""}"></label>
      ${an ? `<p class="small muted full" id="aAviso">Si le cambia el número (por ejemplo, al ponerle la chapeta), la app pasa toda su historia, su foto y sus crías al número nuevo.</p>` : ""}
      <button class="btn full" type="submit">Guardar</button>
    </form>`, (s) => {
    const yaParto = () => an && evDe(an.arete).some((x) => x.tipo === "parto");
    const verParto = () => { $("#lParto", s).hidden = an ? yaParto() || !["lactancia", "seca"].includes($("#aEstado", s).value) : false; };
    verParto(); $("#aEstado", s).addEventListener("change", verParto);
    const verPartos = () => ($("#lNPartos", s).hidden = $("#aSexo", s).value === "M"); verPartos(); $("#aSexo", s).onchange = verPartos;
    $("#fA", s).onsubmit = (ev) => { ev.preventDefault();
      const arete = $("#aArete", s).value.trim(); if (!arete) return;
      const cambia = an && arete !== an.arete;
      const id = cambia || !an ? slug(arete) : an.id;
      if (S.animales.some((a) => a !== an && (a.id === id || a.arete === arete))) return toast("Ya existe una res con ese número");
      const data = { ...e, id, arete, nombre: $("#aNombre", s).value.trim(), raza: $("#aRaza", s).value.trim(), sexo: $("#aSexo", s).value, nacimiento: $("#aNac", s).value, estado: $("#aEstado", s).value, madre: $("#aMadre", s).value.trim(), origen: $("#aOrigen", s).value, proposito: $("#aProp", s).value || null };
      const hs = $("#aHato", s); if (hs) { if (hs.value) data.hato = hs.value; else delete data.hato; }
      const kg = pint($("#aPeso", s).value);
      if (kg && kg !== e.peso) Object.assign(data, { peso: kg, pesoFecha: hoy(), pesoMetodo: "bascula" });
      if (!kg) { delete data.peso; delete data.pesoFecha; delete data.pesoMetodo; }
      if (cambia && !data.nombre && !/^\d+$/.test(an.arete)) data.nombre = an.arete;
      const viejo = an ? an.arete : arete;
      const parto = $("#lParto", s).hidden ? "" : $("#aParto", s).value;
      const nuevoParto = parto && !evDe(viejo).some((x) => x.tipo === "parto" && x.fecha === parto);
      const enApp = evDe(viejo).filter((x) => x.tipo === "parto").length + (nuevoParto ? 1 : 0);
      const total = data.sexo === "M" ? 0 : pint($("#aNPartos", s).value) || 0;
      if (data.estado === "novilla" && (enApp > 0 || total > 0)) return toast("Esta ya parió: no puede ser novilla. Póngala En ordeño o Seca.");
      if (an && an.estado === "novilla" && data.estado === "lactancia" && !enApp && !total) return toast("Si ya está en ordeño es porque parió: ponga la fecha del parto o los partos que lleva.");
      data.partosPrevios = Math.max(0, total - enApp); if (!data.partosPrevios) delete data.partosPrevios;
      guardarYcerrar(async () => { await save("animales", data); if (cambia) await cambiarNumero(an, data); if (nuevoParto) await save("eventos", { id: uid(), arete, tipo: "parto", fecha: parto, nota: an ? "Registrado al editar la res" : "Registrado al ingresar la res" }); }, cambia ? `Listo: ahora es la ${arete}` : "Res guardada");
    };
  });
}

// Cambia el número de una res y pasa al número nuevo todo lo que la nombra
async function cambiarNumero(an, nueva) {
  const viejo = an.arete, nuevo = nueva.arete;
  if (an.id !== nueva.id) await del("animales", an.id);
  for (const e of S.eventos.filter((e) => e.arete === viejo || e.cria === viejo || e.toro === viejo))
    await save("eventos", { ...e, ...(e.arete === viejo ? { arete: nuevo } : {}), ...(e.cria === viejo ? { cria: nuevo } : {}), ...(e.toro === viejo ? { toro: nuevo } : {}) });
  for (const a of S.animales.filter((a) => a.madre === viejo)) await save("animales", { ...a, madre: nuevo });
  for (const o of S.ocupaciones.filter((o) => (o.animales || []).includes(viejo))) await save("ocupaciones", { ...o, animales: o.animales.map((x) => (x === viejo ? nuevo : x)) });
  const f = fotoDe(viejo);
  if (f) { await save("fotos", { ...f, id: nueva.id, arete: nuevo }); if (f.id !== nueva.id) await del("fotos", f.id); }
}

/* corregir o borrar un registro ya guardado */
const puedeEditarEv = (e) => e && (e.tipo !== "venta" || puedeVerPlata());
const botonEv = (e) => (puedeEditarEv(e) ? ` <button type="button" class="linkbtn" data-ev="${esc(e.id)}">Editar</button>` : "");
function formEditarEvento(e, volver) {
  if (!puedeEditarEv(e)) return;
  const t = e.tipo, plata = puedeVerPlata();
  const campo = (id, label, val, extra = "") => `<label class="f">${label}<input id="${id}" value="${esc(val ?? "")}" ${extra} autocomplete="off"></label>`;
  sheet(cab("Editar registro") + `<p class="small muted"><span class="tag">${esc(e.arete)}</span> <b>${esc(etiquetaEvento(e))}</b>${e.estimado ? " · fecha estimada a partir del parto" : ""}${e.por ? " · registró " + esc(e.por.split("@")[0]) : ""}</p>
    <form id="fEv" class="grid2">
      <label class="f">Fecha<input type="date" id="evF" value="${esc(e.fecha || "")}" max="${hoy()}" required></label>
      ${t === "servicio" ? `<label class="f">Cómo fue<select id="evM"><option value="monta">Monta (toro)</option><option value="ia"${e.metodo === "ia" ? " selected" : ""}>Inseminación</option></select></label>
        ${campo("evT", "Toro", e.toro, 'list="evToros"')}<datalist id="evToros">${toros().map((x) => `<option value="${esc(x.arete)}">${esc(x.nombre || "")}</option>`).join("")}</datalist>` : ""}
      ${t === "prenez" ? campo("evMe", "Meses de preñez", e.meses, 'inputmode="numeric"') : ""}
      ${["tratamiento", "vacuna"].includes(t) ? campo("evP", "Producto", e.producto) : ""}
      ${t === "tratamiento" ? campo("evR", "Días de retiro de leche", e.retiroDias, 'inputmode="numeric"') : ""}
      ${t === "leche" ? campo("evL", "Litros", e.litros, 'inputmode="decimal"') : ""}
      ${t === "peso" ? campo("evK", "Kilos", e.kg, 'inputmode="numeric"') : ""}
      ${t === "obs" ? campo("evO", "Qué se vio", e.obs) : ""}
      ${t === "venta" && plata ? campo("evV", "Valor ($)", e.valor, 'inputmode="numeric"') : ""}
      <label class="f full">Nota<input id="evN" value="${esc(e.nota || "")}" autocomplete="off"></label>
      ${t === "parto" ? `<p class="small muted full">Si borra un parto, la cría sigue en el hato. Revise después el estado de la vaca.</p>` : ""}
      <button class="btn full" type="submit">Guardar</button>
      <button class="btn ghost full" type="button" id="evDel">Eliminar este registro</button>
    </form>`, (s) => {
    const fin = () => { if (volver) volver(); };
    $("#fEv", s).onsubmit = (ev) => { ev.preventDefault();
      const fecha = $("#evF", s).value; if (!fecha) return toast("Ponga la fecha");
      const o = { ...e, fecha, nota: $("#evN", s).value.trim(), editado: hoy() };
      const yo = quienSoy(); if (yo) o.editadoPor = yo;
      if (fecha !== e.fecha) delete o.estimado;
      const val = (id) => { const x = $("#" + id, s); return x ? x.value.trim() : null; };
      if (t === "servicio") { o.metodo = val("evM"); const tr = val("evT"); if (o.metodo === "monta" && tr) o.toro = tr; else delete o.toro; }
      if (t === "prenez") { const m = pint(val("evMe")); if (m) o.meses = m; else delete o.meses; }
      if (["tratamiento", "vacuna"].includes(t)) o.producto = val("evP");
      if (t === "tratamiento") { const r = pint(val("evR")); if (r != null) { o.retiroDias = r; o.retiroHasta = add(fecha, r); } else { delete o.retiroDias; delete o.retiroHasta; } }
      if (t === "leche") { const l = pn(val("evL")); if (!l) return toast("Ponga los litros"); o.litros = l; }
      if (t === "peso") { const k = pint(val("evK")); if (!k) return toast("Ponga los kilos"); o.kg = k; }
      if (t === "obs") o.obs = val("evO") || e.obs;
      if (t === "venta" && plata) o.valor = pint(val("evV"));
      if (!o.nota) delete o.nota;
      guardarYcerrar(() => save("eventos", o), "Registro corregido").then(fin);
    };
    $("#evDel", s).onclick = function () { confirmar(this, "Toque otra vez para eliminarlo", () => guardarYcerrar(() => del("eventos", e.id), "Registro eliminado").then(fin)); };
  });
}

function formNacimiento(madre, pre = {}) {
  if (!hembras().length) return faltanAnimales();
  const selM = selectorAnimales(hembras(), { sel: madre ? [madre] : [] });
  sheet(cab("Nacimiento") + `<p class="muted small">Se registra el parto, la cría entra al hato y la madre pasa a ordeño.</p>
    <form id="fN" class="grid2">
      <div class="full"><span class="small muted" style="font-weight:700">Madre</span>${selM.html}</div>
      <label class="f">Fecha del parto<input type="date" id="nFecha" value="${hoy()}" max="${hoy()}" required></label>
      <label class="f">Número de la cría<input id="nArete" required autocomplete="off" value="${esc(pre.cria || "")}"></label>
      <label class="f">Nombre de la cría<input id="nNombre" autocomplete="off"></label>
      <label class="f">Sexo<select id="nSexo"><option value="H">Hembra</option><option value="M"${pre.sexo === "M" ? " selected" : ""}>Macho</option></select></label>
      <label class="f">Raza o padre<input id="nRaza" placeholder="Ej. Holstein × Jersey"></label>
      <label class="f full">Cómo fue el parto<input id="nNota" placeholder="Normal, asistido, retuvo placenta…"></label>
      <button class="btn full" type="submit">Guardar nacimiento</button>
    </form>`, (s) => {
    selM.init(s);
    $("#fN", s).onsubmit = (ev) => { ev.preventDefault();
      const m = S.animales.find((a) => a.arete === selM.get()[0]); if (!m) return toast("Elija la madre"); const arete = $("#nArete", s).value.trim();
      if (!m || !arete) return; if (S.animales.some((a) => a.id === slug(arete))) return toast("Ya existe una res con ese número");
      const fecha = $("#nFecha", s).value;
      guardarYcerrar(async () => {
        await save("animales", { id: slug(arete), arete, nombre: $("#nNombre", s).value.trim(), sexo: $("#nSexo", s).value, raza: $("#nRaza", s).value.trim() || m.raza || "", nacimiento: fecha, estado: "ternera", madre: m.arete, origen: "nacida" });
        await save("eventos", { id: uid(), arete: m.arete, tipo: "parto", fecha, cria: arete, nota: $("#nNota", s).value.trim() });
        await save("animales", { ...m, estado: "lactancia" });
      }, "Nacimiento registrado");
    };
  });
}

function formEvento(tipo, arete, pre = {}) {
  if (!activos().length) return faltanAnimales();
  const esTrat = tipo === "tratamiento", multi = ["tratamiento", "vacuna"].includes(tipo);
  const titulo = { tratamiento: "Tratamiento", servicio: "Monta o inseminación", prenez: "Palpación o diagnóstico", secado: "Secado", vacuna: "Vacuna o desparasitación", celo: "Celo observado" }[tipo] || "Registro";
  const lista = tipo === "secado" ? S.animales.filter((a) => a.estado === "lactancia") : ["servicio", "prenez", "celo"].includes(tipo) ? hembras() : activos();
  if (!lista.length) return sheet(cab(titulo) + `<p class="muted">No hay animales para este registro.</p>`);
  const selA = selectorAnimales(lista, { multi, atajos: tipo === "vacuna", sel: pre.animales || (arete ? [arete] : []) });
  sheet(cab(titulo) + `
    <form id="fE" class="stack">
      <div><span class="small muted" style="font-weight:700">${multi ? "Animales (puede elegir varios)" : "Animal"}</span>${selA.html}</div>
      <div class="grid2">
      <label class="f">Fecha<input type="date" id="eF" value="${hoy()}" required></label>
      ${tipo === "prenez" ? `<div class="full"><span class="f" style="font-size:.88rem;color:var(--muted);font-weight:700">Resultado</span><div class="opciones" style="margin-top:6px"><button type="button" class="chipbtn" data-r="prenez" aria-pressed="${pre.resultado !== "vacia"}">Preñada</button><button type="button" class="chipbtn" data-r="vacia" aria-pressed="${pre.resultado === "vacia"}">Vacía</button></div></div><label class="f" id="lMeses">Meses de preñez (si lo sabe)<input id="eMeses" inputmode="numeric" value="${pre.meses || ""}" placeholder="Ej. 2"></label>` : ""}
      ${tipo === "servicio" ? `<div class="full"><span class="f" style="font-size:.88rem;color:var(--muted);font-weight:700">Cómo fue</span><div class="opciones" style="margin-top:6px"><button type="button" class="chipbtn" data-m="monta" aria-pressed="${pre.metodo !== "ia"}">Monta con toro</button><button type="button" class="chipbtn" data-m="ia" aria-pressed="${pre.metodo === "ia"}">Inseminación</button></div></div>
        <label class="f full" id="lToro">Toro<select id="eToro">${toros().map((t) => `<option value="${esc(t.arete)}"${pre.toro === t.arete ? " selected" : ""}>${esc(t.arete)}${t.nombre ? " · " + esc(t.nombre) : ""}</option>`).join("")}<option value=""${toros().length && !pre.toro ? "" : " selected"}>Otro toro (escribir)</option></select></label>
        <label class="f full" id="lPaj"><span id="lPajT">Pajilla</span><input id="eP" value="${esc(pre.nota || "")}" placeholder="Ej. Pajilla Holstein"></label>` : ""}
      ${esTrat || tipo === "vacuna" ? `<label class="f full">Producto<input id="eP" list="prodList" value="${esc(pre.producto || "")}" placeholder="${esTrat ? "Nombre del medicamento" : "Ej. Aftosa, ivermectina"}" autocomplete="off">${datalistProductos(tipo)}</label>` : ""}
      ${esTrat ? `<label class="f">Días de retiro de leche<input id="eR" inputmode="numeric" value="${pre.retiroDias ?? ""}" placeholder="Ver etiqueta"></label><label class="f">Causa<input id="eC" value="${esc(pre.nota || "")}" placeholder="Mastitis, cojera…"></label><p class="small muted full">Los días de retiro vienen en la etiqueta del producto. Mientras dure, la app le recordará no entregar la leche de esa vaca.</p>` : ""}
      <label class="f full">Nota (opcional)<input id="eN"></label>
      </div>
      <button class="btn" type="submit">Guardar</button>
    </form>`, (s) => {
    selA.init(s);
    let metodo = pre.metodo === "ia" ? "ia" : "monta";
    const verMetodo = () => { if (tipo !== "servicio") return; const otro = !$("#eToro", s).value; $("#lToro", s).hidden = metodo !== "monta" || !toros().length; $("#lPaj", s).hidden = metodo === "monta" && !!toros().length && !otro; $("#lPajT", s).textContent = metodo === "monta" ? "Nombre o número del toro" : "Pajilla"; $("#eP", s).placeholder = metodo === "monta" ? "Ej. Toro del vecino" : "Ej. Pajilla Holstein"; };
    $$("[data-m]", s).forEach((b) => (b.onclick = () => { metodo = b.dataset.m; $$("[data-m]", s).forEach((x) => x.setAttribute("aria-pressed", x === b)); verMetodo(); }));
    if (tipo === "servicio") { $("#eToro", s).onchange = verMetodo; verMetodo(); }
    let res = pre.resultado === "vacia" ? "vacia" : "prenez";
    const lm = $("#lMeses", s); if (lm) lm.hidden = res !== "prenez";
    $$("[data-r]", s).forEach((b) => (b.onclick = () => { res = b.dataset.r; $$("[data-r]", s).forEach((x) => x.setAttribute("aria-pressed", x === b)); if (lm) lm.hidden = res !== "prenez"; }));
    const prodIn = $("#eP", s), retIn = $("#eR", s);
    if (prodIn && retIn) prodIn.addEventListener("input", () => { const p = cfgProd().lista[prodKey(prodIn.value)]; if (p && p.retiroDias != null && !retIn.value) retIn.value = p.retiroDias; });
    $("#fE", s).onsubmit = (ev) => { ev.preventDefault();
      const aretes = selA.get(); if (!aretes.length) return toast(multi ? "Elija al menos un animal" : "Elija el animal");
      const fecha = $("#eF", s).value, t = tipo === "prenez" ? res : tipo;
      const nota = [$("#eC", s)?.value.trim(), $("#eN", s).value.trim()].filter(Boolean).join(" · ");
      const producto = prodIn && prodIn.value.trim() ? prodIn.value.trim() : null;
      const r = esTrat ? pint(retIn.value) : null;
      guardarYcerrar(async () => {
        for (const ar of aretes) {
          const a = S.animales.find((x) => x.arete === ar);
          const o = { id: uid(), arete: ar, tipo: t, fecha, nota };
          if (t === "prenez") { const m = pint($("#eMeses", s).value); if (m) o.meses = m; }
          if (tipo === "servicio") { o.metodo = metodo; const tr = metodo === "monta" && toros().length ? $("#eToro", s).value : ""; if (tr) o.toro = tr; else if (producto) o.nota = [producto, nota].filter(Boolean).join(" · "); }
          else if (producto) o.producto = producto;
          if (esTrat && r != null) { o.retiroDias = r; o.retiroHasta = add(fecha, r); }
          await save("eventos", o);
          if (t === "secado") await save("animales", { ...a, estado: "seca" });
        }
        if (producto && (esTrat || tipo === "vacuna")) await recordarProducto(producto, tipo, r);
      }, esTrat && r != null ? `Guardado. Leche en retiro hasta el ${fmt(add(fecha, r))}` : aretes.length > 1 ? `Guardado en ${aretes.length} animales` : "Guardado");
    };
  });
}

function formObs(arete, obsPre) {
  if (!activos().length) return faltanAnimales();
  const selA = selectorAnimales(activos(), { sel: arete ? [arete] : [] });
  const ini = OBS.includes(obsPre) ? obsPre : OBS[0];
  sheet(cab("Observación") + `
    <form id="fO" class="stack">
      <div><span class="small muted" style="font-weight:700">Animal</span>${selA.html}</div>
      <div><span class="small muted" style="font-weight:700">¿Qué vio?</span><div class="opciones" style="margin-top:6px">${OBS.map((o) => `<button type="button" class="chipbtn" data-o="${esc(o)}" aria-pressed="${o === ini}">${esc(o)}</button>`).join("")}</div></div>
      <label class="f">Detalle (opcional)<input id="oN" placeholder="Ej. cuarto trasero derecho"></label>
      <button class="btn" type="submit">Guardar</button>
      <button class="btn ghost" type="button" id="oSint">Está enfermo: revisar síntomas</button>
    </form>`, (s) => {
    selA.init(s);
    let sel = ini;
    $$("[data-o]", s).forEach((b) => (b.onclick = () => { sel = b.dataset.o; $$("[data-o]", s).forEach((x) => x.setAttribute("aria-pressed", x === b)); }));
    $("#oSint", s).onclick = () => formSintomas(selA.get()[0]);
    $("#fO", s).onsubmit = (ev) => { ev.preventDefault();
      const a = selA.get()[0]; if (!a) return toast("Elija el animal");
      const o = sel === "Celo" ? { id: uid(), arete: a, tipo: "celo", fecha: hoy(), nota: $("#oN", s).value.trim() } : { id: uid(), arete: a, tipo: "obs", obs: sel, fecha: hoy(), nota: $("#oN", s).value.trim() };
      guardarYcerrar(() => save("eventos", o), "Observación guardada");
    };
  });
}

function formCalidad() {
  sheet(cab("Análisis de calidad") + `
    <form id="fC" class="grid2">
      <label class="f full">Fecha del análisis<input type="date" id="cF" value="${hoy()}" required></label>
      <label class="f">Grasa %<input id="cG" inputmode="decimal" placeholder="3,50"></label>
      <label class="f">Proteína %<input id="cP" inputmode="decimal" placeholder="3,10"></label>
      <label class="f">Sólidos totales %<input id="cS" inputmode="decimal" placeholder="12,20"></label>
      <label class="f">Células somáticas<input id="cC" inputmode="numeric" placeholder="250000"></label>
      <label class="f full">Bacterias (UFC)<input id="cU" inputmode="numeric" placeholder="80000"></label>
      <button class="btn full" type="submit">Guardar</button>
    </form>`, (s) => {
    $("#fC", s).onsubmit = (ev) => { ev.preventDefault();
      guardarYcerrar(() => save("calidad", { id: uid(), fecha: $("#cF", s).value, grasa: pn($("#cG", s).value), proteina: pn($("#cP", s).value), solidos: pn($("#cS", s).value), ccs: pint($("#cC", s).value), ufc: pint($("#cU", s).value) }), "Análisis guardado");
    };
  });
}

function detalle(arete) {
  const an = S.animales.find((a) => a.arete === arete); if (!an) return;
  const c = ciclo(an); const ev = evDe(arete).reverse(); const ordParto = new Map(evDe(arete).filter((e) => e.tipo === "parto").map((e, i) => [e.id, i + 1 + (an.partosPrevios || 0)])); const crias = S.animales.filter((a) => a.madre === arete);
  const r = retiro(arete);
  const hembraAdulta = an.sexo !== "M" && !["ternera"].includes(an.estado);
  const plata = puedeVerPlata(); const w = pesoAnimal(an), v = plata ? valorAnimal(an) : null, dsc = plata ? evalDescarte(an) : null;
  sheet(`<div class="row spread"><div class="row" style="gap:8px"><span class="tag">${esc(an.arete)}</span><h2>${esc(nombreVisible(an))}</h2></div><button class="btn ghost sm" data-close type="button">Cerrar</button></div>
    <div class="row spread"><div>${chips(an, c)}</div><button class="btn ghost sm" type="button" data-x="hv">📋 Hoja de vida</button></div>
    ${an.revisar ? `<div class="alerta"><span class="quien">Por revisar</span><span>${esc(an.revisar)}</span><button class="btn ghost sm" type="button" data-x="revisado" style="margin-top:6px">Ya lo revisé</button></div>` : ""}
    ${r ? `<div class="alerta bad"><span class="quien">Leche en retiro</span><span>No entregar hasta el ${fmt(r.retiroHasta)} inclusive${r.producto ? " · " + esc(r.producto) : ""}.</span></div>` : ""}
    <div class="facts small muted"><div>Raza<b>${esc(an.raza || "–")}</b></div><div>Edad<b>${edadTxt(an.nacimiento)}</b></div><div>Madre<b>${esc(an.madre || "–")}</b></div>
      <div>Partos<b>${c.nPartos}</b></div><div>Días en leche<b>${c.del ?? "–"}</b></div><div>Parto prob.<b>${fmt(c.fpp)}</b></div>
      <div>Peso<b>${nf(w.kg)} kg${w.aprox ? " aprox." : ""}</b></div>${plata ? `<div class="full" style="grid-column:span 2">Valor estimado<b>${v ? pesos(v.valor) : "–"}</b></div>` : ""}</div>
    ${v ? `<p class="small muted" style="margin-top:-6px">${esc(v.base)}${v.descarte && /por cabeza/.test(v.base) ? ` · como descarte ${pesos(v.descarte.valor)}` : ""}${v.tope ? ". Es un tope: ponga en Precios lo que pagan por vaca de descarte en su zona." : ""}</p>` : ""}
    ${esCarne(an) ? (() => { const g = gananciaAnimal(an); return g.p.length ? `<div class="panel stack"><span class="eyebrow">Ganancia de peso</span><div class="facts small muted"><div>Gana por día<b>${g.gdp != null ? nf(g.gdp) + " g" : "–"}</b></div><div>Hoy ≈<b>${g.pesoHoy != null ? nf(g.pesoHoy) + " kg" : "–"}</b></div><div>Peso objetivo<b>${nf(g.objetivo)} kg${g.listo ? " ✓" : g.fechaSalida ? " · " + fmt(g.fechaSalida) : ""}</b></div></div>${sparkline(g.p.map((x) => ({ f: x.fecha, v: x.kg })), 280, 48)}</div>` : `<p class="small muted">Sin pesajes todavía. Pésela con báscula o cinta para ver cuánto gana por día.</p>`; })() : ""}
    ${dsc ? `<div class="alerta"><span class="quien">Candidata a descarte</span><span>${esc(capital(dsc.motivos.join(", ")))}.</span></div>` : ""}
    ${an.estado === "lactancia" ? `<div><span class="small muted" style="font-weight:700">¿Cómo está dando leche?</span><div class="opciones" style="margin-top:6px">${["alta", "media", "baja"].map((n) => `<button type="button" class="chipbtn" data-n="${n}" aria-pressed="${an.nivel === n}">${n[0].toUpperCase() + n.slice(1)}</button>`).join("")}</div></div>` : ""}
    ${crias.length ? `<div class="small"><span class="eyebrow">Crías</span><br>${crias.map((x) => `<span class="tag">${esc(x.arete)}</span> ${esc(x.nombre || "")}`).join(" · ")}</div>` : ""}
    <div class="acciones">
      <button class="accion" type="button" data-x="obs"><b>Observación</b></button>
      <button class="accion" type="button" data-x="tratamiento"><b>Tratamiento</b></button>
      ${hembraAdulta ? `<button class="accion" type="button" data-x="servicio"><b>Servicio</b></button><button class="accion" type="button" data-x="prenez"><b>Diagnóstico</b></button><button class="accion" type="button" data-x="nac"><b>Parto</b></button>` : ""}
      ${an.estado === "lactancia" ? `<button class="accion" type="button" data-x="secado"><b>Secar</b></button>` : ""}
      <button class="accion" type="button" data-x="peso"><b>Registrar peso</b></button>
      <button class="accion" type="button" data-x="sintomas"><b>Revisar síntomas</b></button>
      <button class="accion" type="button" data-x="foto"><b>📷 Foto</b></button>
      ${hatosLista().length ? `<button class="accion" type="button" data-x="mover"><b>Mover de hato</b></button>` : ""}
    </div>
    <div><span class="eyebrow">Historial</span><div class="timeline" style="margin-top:8px">${ev.length ? ev.map((e) => `<div><span class="small muted">${fmt(e.fecha)}</span> · <b>${esc(etiquetaEvento(e))}</b>${e.cria ? ` (cría ${esc(e.cria)})` : ""}${e.producto ? " · " + esc(e.producto) : ""}${e.retiroHasta ? ` · retiro hasta ${fmt(e.retiroHasta)}` : ""}${e.kg ? ` · ${nf(e.kg)} kg` : ""}${e.litros ? ` · ${nf(e.litros, 1)} L` : ""}${e.valor && plata ? ` · ${pesos(e.valor)}` : ""}${e.tipo === "salud" && e.posibles ? `<br><span class="small">Posibles: ${esc(e.posibles.slice(0, 3).join(", ") || "sin coincidencias")}</span>` : ""}${e.nota || e.por || e.quien ? `<br><span class="small muted">${esc([e.quien ? "palpó " + e.quien : "", e.nota || "", e.por ? "por " + e.por.split("@")[0] : ""].filter(Boolean).join(" · "))}</span>` : ""}${botonEv(e)}</div>`).join("") : '<div class="muted">Sin registros.</div>'}</div></div>
    <div class="row"><button class="btn ghost sm" type="button" data-x="editar">Editar datos</button>${plata ? `<button class="btn ghost sm" type="button" data-x="vender">${an.estado === "vendida" ? "Ya vendida" : "Vender"}</button><button class="btn ghost sm" type="button" data-x="borrar">Eliminar</button>` : ""}</div>`,
  (s) => {
    $$("[data-n]", s).forEach((b) => (b.onclick = async () => { await save("animales", { ...an, nivel: b.dataset.n }); toast("Producción actualizada"); render(); detalle(arete); }));
    $$("[data-ev]", s).forEach((b) => (b.onclick = () => formEditarEvento(S.eventos.find((x) => x.id === b.dataset.ev), () => detalle(arete))));
    $$("[data-x]", s).forEach((b) => (b.onclick = function () {
      const x = b.dataset.x;
      if (x === "editar") formAnimal(an);
      else if (x === "vender") { if (an.estado !== "vendida") formVenta(an); }
      else if (x === "peso") formPeso(an);
      else if (x === "sintomas") formSintomas(arete);
      else if (x === "hv") hojaVida(arete);
      else if (x === "foto") opcionesFoto(an, () => detalle(arete));
      else if (x === "mover") formMover({ animales: [arete] });
      else if (x === "revisado") { const { revisar, ...resto } = an; save("animales", resto).then(() => { toast("Listo"); render(); detalle(arete); }); }
      else if (x === "borrar") confirmar(this, "Toque otra vez para eliminar", () => guardarYcerrar(async () => { await del("animales", an.id); if (fotoDe(an.arete)) await del("fotos", fotoDe(an.arete).id); }, "Res eliminada"));
      else abrir(x, arete);
    }));
  });
}

/* ---------- mercado: peso, precios del ganado y descarte ---------- */
let MERCADO = null; // precios de referencia (precios.json, de Fedegán)
const PESO_RAZA = { holstein: 600, jersey: 400, normando: 560, ayrshire: 500, "pardo suizo": 620, gyr: 450, girolando: 500, cruce: 500 };
const avg = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const razaKey = (r) => String(r || "").trim() || "Sin raza";
function pesoAdultoRaza(raza) { const r = String(raza || "").toLowerCase(); const k = Object.keys(PESO_RAZA).find((x) => r.includes(x)); return k ? PESO_RAZA[k] : 500; }
function pesoCinta(cm) { const m = cm / 100; return Math.round(80 * m * m * m); } // fórmula de Crevat: perímetro torácico
function pesoAnimal(an) {
  if (an.peso) return { kg: an.peso, aprox: false, fecha: an.pesoFecha, metodo: an.pesoMetodo };
  const adulto = pesoAdultoRaza(an.raza) * (an.sexo === "M" && an.estado !== "ternera" ? 1.4 : 1);
  if (!an.nacimiento) return { kg: an.estado === "ternera" ? 90 : Math.round(adulto * (an.estado === "novilla" ? 0.75 : 1)), aprox: true };
  const dias = Math.max(0, diff(hoy(), an.nacimiento));
  return { kg: Math.round(Math.min(adulto, adulto * 0.07 + dias * (adulto > 550 ? 0.7 : 0.55))), aprox: true };
}
const cfgP = () => ({ regionGordo: "Bogotá", regionFlaco: "Magdalena Medio y Santanderes", cabeza: {}, ...(S.config.find((c) => c.id === "precios") || {}), id: "precios" });
const fmtPer = (p) => { if (!p) return "–"; if (/^\d{4}-\d{2}$/.test(p)) { const [y, m] = p.split("-"); return MES[Number(m) - 1] + " " + y; } return fmt(p); };
function ultimoDe(serie, region) { for (let i = serie.length - 1; i >= 0; i--) if (serie[i][region]) return { v: serie[i][region], f: serie[i].fecha || serie[i].periodo }; return null; }
function refPrecios() {
  const p = cfgP(), m = MERCADO;
  if (!m) return {};
  return { gordo: ultimoDe(m.gordo.serie, p.regionGordo) || ultimoDe(m.gordo.serie, "Nacional"), flacoM: ultimoDe(m.flacoMachos.serie, p.regionFlaco), flacoH: ultimoDe(m.flacoHembras.serie, p.regionFlaco) };
}
function precioKg(cat) {
  const p = cfgP(), r = refPrecios();
  const propio = { descarte: p.descarteKg, gordo: p.gordoKg, macho: p.machoKg, hembra: p.hembraKg }[cat];
  if (propio) return { v: propio, propio: true };
  const ref = { descarte: r.gordo, gordo: r.gordo, macho: r.flacoM, hembra: r.flacoH }[cat];
  return ref ? { v: ref.v, propio: false, fecha: ref.f } : null;
}
function valorAnimal(an) {
  if (an.estado === "vendida") return null;
  const c = ciclo(an), w = pesoAnimal(an), cab = (cfgP().cabeza || {})[razaKey(an.raza)] || {};
  const porKg = (cat, nombre) => { const pr = precioKg(cat); return pr ? { valor: Math.round(w.kg * pr.v), base: `${nf(w.kg)} kg${w.aprox ? " aprox." : ""} × ${pesos(pr.v)} (${nombre}${pr.propio ? ", su precio" : ", referencia Fedegán"})`, tope: cat === "descarte" && !pr.propio } : null; };
  let res, descarte = null;
  if (an.estado === "ceba") res = w.kg >= 380 ? porKg("gordo", "ganado gordo") : porKg(an.sexo === "M" ? "macho" : "hembra", an.sexo === "M" ? "macho de levante" : "hembra de levante");
  else if (an.sexo === "M") res = an.estado === "ternera" ? porKg("macho", "ternero de levante") : porKg("gordo", "ganado gordo");
  else if (an.estado === "ternera") res = porKg("hembra", "hembra de levante");
  else if (an.estado === "novilla") res = c.prenada && cab.novilla ? { valor: cab.novilla, base: `novilla preñada ${razaKey(an.raza)}, su precio por cabeza` } : porKg("hembra", "hembra de levante");
  else { descarte = porKg("descarte", "vaca de descarte"); res = cab.vaca ? { valor: cab.vaca, base: `vaca lechera ${razaKey(an.raza)}, su precio por cabeza` } : descarte; }
  return res ? { ...res, descarte, peso: w } : null;
}
function evalDescarte(an) {
  if (an.sexo === "M" || !["lactancia", "seca"].includes(an.estado)) return null;
  const c = ciclo(an), h = hoy(), motivos = []; let pts = 0;
  if (an.estado === "lactancia" && an.nivel === "baja") { pts += 2; motivos.push("da poca leche"); }
  if (!c.prenada) {
    const post = evDe(an.arete).filter((e) => e.fecha >= (c.ultParto || "0000"));
    if (c.nServ >= 3) { pts += 2; motivos.push(`${c.nServ} servicios sin quedar preñada`); }
    if (c.dAbiertos != null && c.dAbiertos > 150) { pts += c.dAbiertos > 200 ? 2 : 1; motivos.push(`${c.dAbiertos} días abierta`); }
    if (post.some((e) => e.tipo === "vacia")) { pts += 1; motivos.push("diagnóstico de vacía"); }
  }
  const mast = S.eventos.filter((e) => e.arete === an.arete && e.fecha >= add(h, -365) &&
    ((e.tipo === "tratamiento" && /mastitis|ubre|intramamari/i.test((e.nota || "") + " " + (e.producto || ""))) || (e.tipo === "obs" && ["Ubre caliente o hinchada", "Leche con grumos"].includes(e.obs)))).length;
  if (mast >= 2) { pts += 2; motivos.push(`${mast} casos de mastitis en el último año`); }
  const edad = an.nacimiento ? diff(h, an.nacimiento) / 365.25 : null;
  if ((edad && edad >= 10) || c.nPartos >= 7) { pts += 1; motivos.push(edad && edad >= 10 ? `${Math.floor(edad)} años de edad` : `${c.nPartos} partos`); }
  if (c.prenada) pts -= 2;
  return pts >= 3 ? { pts, motivos, valor: valorAnimal(an) } : null;
}
function candidatasDescarte() { return S.animales.map((an) => ({ an, d: evalDescarte(an) })).filter((x) => x.d).sort((a, b) => b.d.pts - a.d.pts); }
function tendenciaGordo() {
  if (!MERCADO) return null;
  const reg = cfgP().regionGordo, s = MERCADO.gordo.serie.filter((x) => x[reg]);
  if (s.length < 12) return null;
  const v = s.map((x) => x[reg]), ult4 = avg(v.slice(-4)), prev = avg(v.slice(-16, -4));
  return { reg, pct: (ult4 / prev - 1) * 100, ult: s[s.length - 1], serie: s.slice(-26).map((x) => ({ f: x.fecha, v: x[reg] })) };
}
function resumenValor() {
  const vivos = S.animales.filter((a) => a.estado !== "vendida");
  let total = 0, aprox = 0, sinPrecio = 0; const g = { leche: { n: 0, valor: 0 }, ceba: { n: 0, valor: 0 } };
  vivos.forEach((an) => { const k = esCarne(an) ? "ceba" : "leche"; g[k].n++; const v = valorAnimal(an); if (!v) { sinPrecio++; return; } total += v.valor; g[k].valor += v.valor; if (v.peso.aprox && !/por cabeza/.test(v.base)) aprox++; });
  return { total, aprox, sinPrecio, n: vivos.length, leche: g.leche, ceba: g.ceba };
}
function sparkline(puntos, w = 280, h = 56) {
  if (!puntos || puntos.length < 2) return "";
  const vs = puntos.map((p) => p.v), lo = Math.min(...vs), hi = Math.max(...vs), r = hi - lo || 1;
  const xy = puntos.map((p, i) => [4 + (i * (w - 8)) / (puntos.length - 1), 6 + (h - 12) * (1 - (p.v - lo) / r)]);
  const d = xy.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  const u = xy[xy.length - 1];
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="Precio de las últimas semanas"><path d="${d} L${u[0].toFixed(1)} ${h} L4 ${h} Z" fill="var(--brand-soft)"/><path d="${d}" fill="none" stroke="var(--brand)" stroke-width="2"/><circle cx="${u[0]}" cy="${u[1]}" r="3.5" fill="var(--brand)"/></svg>`;
}
async function cargarMercado() {
  const guard = S.config.find((c) => c.id === "mercado"); if (guard) MERCADO = guard.datos;
  try {
    const r = await fetch("precios.json", { cache: "no-cache" });
    if (r.ok) { const d = await r.json(); if (d && d.gordo && d.gordo.serie) { MERCADO = d; await save("config", { id: "mercado", datos: d }); render(); } }
  } catch (e) { /* sin señal: se usan los últimos precios guardados */ }
}

function panelMercado() {
  const t = tendenciaGordo(), rv = resumenValor(), cand = candidatasDescarte(), r = refPrecios();
  return `<div class="panel stack">
    <div class="row spread"><h3>Valor del hato</h3><button class="btn ghost sm" type="button" id="hPrecios">Precios</button></div>
    <div class="kpis">
      <div class="kpi"><span class="eyebrow">Ganado de leche · ${rv.leche.n}</span><b>${rv.leche.valor ? pesos(rv.leche.valor) : "–"}</b><span class="small muted">vacas, novillas, terneras y toros</span></div>
      <div class="kpi"><span class="eyebrow">Ganado de ceba · ${rv.ceba.n}</span><b>${rv.ceba.valor ? pesos(rv.ceba.valor) : "–"}</b><span class="small muted">levante y ceba</span></div>
    </div>
    <div class="kpis">
      <div class="kpi"><span class="eyebrow">Valor total</span><b>${rv.total ? pesos(rv.total) : "–"}</b><span class="small muted">${rv.n} animales${rv.aprox ? ` · ${rv.aprox} con peso aproximado` : ""}</span></div>
      <div class="kpi"><span class="eyebrow">Ganado gordo · ${esc(t ? t.reg : cfgP().regionGordo)}</span><b>${r.gordo ? pesos(r.gordo.v) : "–"}</b><span class="small muted">${t ? `<span class="delta ${t.pct >= 0 ? "up" : "down"}">${t.pct >= 0 ? "▲" : "▼"} ${nf(Math.abs(t.pct), 1)}%</span> vs. 3 meses` : MERCADO ? "" : "Sin precios todavía"}</span></div>
    </div>
    ${t ? `<div>${sparkline(t.serie)}<div class="row spread small muted"><span>${fmt(t.serie[0].f)}</span><span>$ por kilo en pie, semanal</span><span>${fmt(t.ult.fecha)}</span></div></div>` : ""}
    ${rv.aprox ? `<p class="small muted">Los pesos aproximados salen de la raza y la edad. Mida el pecho con cinta en la ficha de cada animal para un valor más real.</p>` : ""}
    <div class="stack">
      <div class="row spread"><b>Candidatas a descarte</b><span class="small muted">${cand.length || "ninguna"}</span></div>
      ${cand.length ? cand.map(({ an, d }) => `<button class="card" type="button" data-a="${esc(an.arete)}">
        <div class="row spread"><div class="row" style="gap:8px"><span class="tag">${esc(an.arete)}</span><h3>${esc(nombreVisible(an))}</h3></div><b class="num">${d.valor && d.valor.descarte ? "≈ " + pesos(d.valor.descarte.valor) : ""}</b></div>
        <span class="small muted">${esc(capital(d.motivos.join(", ")))}.</span></button>`).join("")
      : `<p class="small muted">Aquí aparecen las vacas que conviene revisar para vender: poca leche, muchos días vacía, servicios repetidos o mastitis frecuente.</p>`}
    </div>
  </div>`;
}

function formPrecios() {
  const p = cfgP(), m = MERCADO, r = refPrecios();
  const razas = [...new Set(S.animales.filter((a) => a.sexo !== "M" && a.estado !== "vendida").map((a) => razaKey(a.raza)))].sort();
  const sel = (id, lista, actual) => `<select id="${id}">${lista.map((x) => `<option${x === actual ? " selected" : ""}>${esc(x)}</option>`).join("")}</select>`;
  const campo = (id, label, val, ref) => `<label class="f">${label}<input id="${id}" inputmode="numeric" value="${val ?? ""}" placeholder="${ref ? "Ref. " + nf(ref.v) : ""}"></label>`;
  sheet(cab("Precios del ganado") + `
    ${m ? `<div class="panel stack">
      <span class="eyebrow">Referencia Fedegán · ${esc(m.unidad || "$ por kilo en pie")}</span>
      <div class="grid2">
        <label class="f">Región ganado gordo${sel("pRegG", m.gordo.regiones, p.regionGordo)}</label>
        <label class="f">Región ganado flaco${sel("pRegF", m.flacoMachos.regiones, p.regionFlaco)}</label>
      </div>
      <div class="tablewrap"><table>
        <tr><th>Categoría</th><th class="r">$/kg</th><th>Fecha</th></tr>
        <tr><td>Ganado gordo (novillo)</td><td class="r">${r.gordo ? pesos(r.gordo.v) : "–"}</td><td>${r.gordo ? fmt(r.gordo.f) : "–"}</td></tr>
        <tr><td>Machos de levante</td><td class="r">${r.flacoM ? pesos(r.flacoM.v) : "–"}</td><td>${r.flacoM ? fmtPer(r.flacoM.f) : "–"}</td></tr>
        <tr><td>Hembras de levante</td><td class="r">${r.flacoH ? pesos(r.flacoH.v) : "–"}</td><td>${r.flacoH ? fmtPer(r.flacoH.f) : "–"}</td></tr>
      </table></div>
      <p class="small muted">Fuente: <a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.fuente)}</a>. Fedegán no publica precio de vaca de descarte ni de lecheras por cabeza; mientras no ponga los suyos, la vaca se valora al precio del ganado gordo, que es un tope: normalmente se paga menos.</p>
    </div>` : `<p class="muted">Todavía no hay precios de referencia. Abra la app con señal para descargarlos.</p>`}
    <form id="fP" class="stack">
      <div class="panel stack"><span class="eyebrow">Lo que le pagan en su zona ($ por kilo en pie, opcional)</span>
        <div class="grid2">
          ${campo("pDesc", "Vaca de descarte", p.descarteKg, null)}
          ${campo("pGordo", "Ganado gordo / toro", p.gordoKg, r.gordo)}
          ${campo("pMacho", "Ternero macho", p.machoKg, r.flacoM)}
          ${campo("pHembra", "Hembra de levante", p.hembraKg, r.flacoH)}
        </div>
      </div>
      <div class="panel stack"><span class="eyebrow">Lecheras por cabeza ($, opcional)</span>
        <p class="small muted">Lo que se paga en su zona por una vaca en producción o una novilla preñada de cada raza.</p>
        ${razas.length ? `<div class="tablewrap"><table><tr><th>Raza</th><th>Vaca en producción</th><th>Novilla preñada</th></tr>
          ${razas.map((rz, i) => { const c = (p.cabeza || {})[rz] || {}; return `<tr><td>${esc(rz)}</td><td><input id="pV${i}" data-raza="${esc(rz)}" inputmode="numeric" value="${c.vaca ?? ""}" placeholder="$"></td><td><input id="pN${i}" inputmode="numeric" value="${c.novilla ?? ""}" placeholder="$"></td></tr>`; }).join("")}
        </table></div>` : `<p class="small muted">Agregue vacas al hato para poner precios por raza.</p>`}
      </div>
      <button class="btn" type="submit">Guardar precios</button>
    </form>`, (s) => {
    $("#fP", s).onsubmit = (ev) => { ev.preventDefault();
      const cabeza = { ...(p.cabeza || {}) };
      razas.forEach((rz, i) => { cabeza[rz] = { vaca: pint($("#pV" + i, s).value), novilla: pint($("#pN" + i, s).value) }; });
      const g = $("#pRegG", s), f = $("#pRegF", s);
      guardarYcerrar(() => save("config", { ...p, regionGordo: g ? g.value : p.regionGordo, regionFlaco: f ? f.value : p.regionFlaco,
        descarteKg: pint($("#pDesc", s).value), gordoKg: pint($("#pGordo", s).value), machoKg: pint($("#pMacho", s).value), hembraKg: pint($("#pHembra", s).value), cabeza }), "Precios guardados");
    };
  });
}

function formPeso(an) {
  sheet(cab(`Peso de ${esc(an.arete)}${an.nombre ? " · " + esc(an.nombre) : ""}`) + `
    <form id="fW" class="stack">
      <div class="opciones"><button type="button" class="chipbtn" data-m="cinta" aria-pressed="true">Con cinta</button><button type="button" class="chipbtn" data-m="bascula" aria-pressed="false">Con báscula</button></div>
      <label class="f" id="wLabel">Perímetro del pecho (cm)<input class="big" id="wVal" inputmode="decimal" placeholder="0"></label>
      <p class="small muted" id="wAyuda">Pase la cinta por detrás de las patas delanteras, justo detrás de la cruz, con el animal parado derecho.</p>
      <div class="row spread"><span class="muted">Peso</span><b class="num" id="wKg" style="font-size:1.4rem">–</b></div>
      <label class="f">Fecha<input type="date" id="wF" value="${hoy()}" max="${hoy()}"></label>
      <button class="btn" type="submit">Guardar peso</button>
    </form>`, (s) => {
    let metodo = "cinta";
    const calc = () => { const v = pn($("#wVal", s).value); const kg = v == null ? null : metodo === "cinta" ? pesoCinta(v) : Math.round(v); $("#wKg", s).textContent = kg ? nf(kg) + " kg" + (metodo === "cinta" ? " aprox." : "") : "–"; return kg; };
    $$("[data-m]", s).forEach((b) => (b.onclick = () => { metodo = b.dataset.m; $$("[data-m]", s).forEach((x) => x.setAttribute("aria-pressed", x === b));
      $("#wLabel", s).firstChild.textContent = metodo === "cinta" ? "Perímetro del pecho (cm)" : "Peso en báscula (kg)"; $("#wAyuda", s).hidden = metodo !== "cinta"; calc(); }));
    $("#wVal", s).oninput = calc; $("#wVal", s).focus();
    $("#fW", s).onsubmit = (ev) => { ev.preventDefault();
      const kg = calc(); if (!kg || kg < 20 || kg > 1500) return toast("Revise la medida: el peso no da razonable");
      const fecha = $("#wF", s).value, v = pn($("#wVal", s).value);
      guardarYcerrar(async () => {
        await save("animales", { ...an, peso: kg, pesoFecha: fecha, pesoMetodo: metodo });
        await save("eventos", { id: uid(), arete: an.arete, tipo: "peso", fecha, kg, nota: metodo === "cinta" ? `Cinta: ${nf(v)} cm` : "Báscula" });
      }, `Peso guardado: ${nf(kg)} kg`);
    };
  });
}

function formVenta(an) {
  const v = valorAnimal(an), w = pesoAnimal(an), d = evalDescarte(an);
  sheet(cab(`Vender ${esc(an.arete)}${an.nombre ? " · " + esc(an.nombre) : ""}`) + `
    ${v ? `<p class="muted small">Valor estimado: <b>${pesos(v.valor)}</b> (${esc(v.base)}).</p>` : ""}
    <form id="fV" class="grid2">
      <label class="f">Fecha<input type="date" id="vF" value="${hoy()}" max="${hoy()}" required></label>
      <label class="f">Motivo<select id="vM"><option>Descarte</option><option>Venta de cría</option><option>Venta de novilla o vaca</option><option>Otra</option></select></label>
      <label class="f">Precio recibido ($)<input id="vP" inputmode="numeric" placeholder="Total"></label>
      <label class="f">Peso de venta (kg)<input id="vK" inputmode="numeric" value="${w.aprox ? "" : w.kg}"></label>
      <label class="f full">Comprador o nota<input id="vN" autocomplete="off"></label>
      <button class="btn full" type="submit">Registrar venta</button>
    </form>`, (s) => {
    if (!d && an.estado === "ternera") $("#vM", s).value = "Venta de cría";
    else if (!d) $("#vM", s).value = "Venta de novilla o vaca";
    $("#fV", s).onsubmit = (ev) => { ev.preventDefault();
      const valor = pint($("#vP", s).value), kg = pint($("#vK", s).value), fecha = $("#vF", s).value;
      const nota = [$("#vM", s).value, kg && valor ? `${pesos(valor / kg)}/kg` : "", $("#vN", s).value.trim()].filter(Boolean).join(" · ");
      guardarYcerrar(async () => {
        await save("eventos", { id: uid(), arete: an.arete, tipo: "venta", fecha, valor, kg, nota });
        await save("animales", { ...an, estado: "vendida", fechaSalida: fecha });
      }, "Venta registrada");
    };
  });
}

/* ---------- plata: costos, utilidad por litro y simulador de pago ---------- */
const CATS = ["Concentrado y sales", "Medicamentos y veterinario", "Inseminación y genética", "Mano de obra", "Fertilizantes y potreros",
  "Combustible, energía y agua", "Arriendo", "Mantenimiento y equipos", "Cuotas y parafiscales", "Otros"];
const CAT_COLANTA = (g) => /CONCENTRADO|SAL/i.test(g) ? "Concentrado y sales" : /MEDICAMENTO|AGROQU/i.test(g) ? "Medicamentos y veterinario" : "Otros";
let mesPlata = hoy().slice(0, 7);
const cfgCostos = () => ({ fijos: [], familiarMes: null, incluirFamiliar: true, ...(S.config.find((c) => c.id === "costos") || {}), id: "costos" });
const nombreMes = (m) => { const [y, mm] = m.split("-"); return ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"][Number(mm) - 1] + " " + y; };
const mesMas = (m, n) => { const [y, mm] = m.split("-").map(Number); const d = new Date(y, mm - 1 + n, 1); return d.getFullYear() + "-" + pad(d.getMonth() + 1); };
const enMes = (f, m) => typeof f === "string" && f.startsWith(m);

function liqDeFecha(f) { return S.liquidaciones.find((l) => l.desde <= f && f <= l.hasta) || null; }
function ingresoLecheMes(m) {
  const precioCfg = cfg().precioLitro; let litros = 0, ingreso = 0, estimado = false;
  S.entregas.filter((e) => enMes(e.fecha, m)).forEach((e) => {
    litros += e.litros || 0;
    const l = liqDeFecha(e.fecha);
    if (l && l.precioPagado) ingreso += e.litros * l.precioPagado;
    else if (precioCfg) { ingreso += e.litros * precioCfg; estimado = true; }
  });
  return { litros, ingreso, estimado };
}
function gastosMes(m) {
  const filas = [];
  const rango = (g) => (g.hasta && g.hasta > g.fecha ? ` · repartido ${fmt(g.fecha)} a ${fmt(g.hasta)}` : "");
  S.gastos.filter((g) => !g.ajuste).forEach((g) => { const v = parteEnMes(g, m); if (v) filas.push({ ...g, valor: v, total: g.valor, reparto: rango(g), origen: "manual" }); });
  const conAjuste = (r) => {
    const a = S.gastos.find((g) => g.ajuste && g.id === r.id);
    if (!a) { const v = parteEnMes(r, m); if (v) filas.push({ ...r, valor: v, total: r.valor }); return; }
    if (a.excluido) return;
    const tot = a.valor ?? r.valor, v = parteEnMes({ fecha: r.fecha, hasta: a.hasta || r.hasta, valor: tot }, m);
    if (v) filas.push({ ...r, categoria: a.categoria || r.categoria, descripcion: a.descripcion || r.descripcion, valor: v, total: tot, hasta: a.hasta, reparto: rango({ fecha: r.fecha, hasta: a.hasta }), potreroId: a.potreroId || null, editado: true, original: r.valor });
  };
  S.liquidaciones.filter((l) => enMes(l.hasta, m) || (l.desde && enMes(l.desde, m)) || S.gastos.some((g) => g.ajuste && g.hasta && g.id.startsWith(`col-${l.id}-`))).forEach((l) => {
    (l.compras || []).forEach((c) => c.valor && conAjuste({ id: `col-${l.id}-${c.grupo}`, fecha: l.desde || l.hasta, hasta: l.hasta, categoria: CAT_COLANTA(c.grupo), descripcion: `Agrocolanta sem. ${l.semana}: ${capital(c.grupo)}${c.kg ? ` (${nf(c.kg)} kg)` : ""}`, valor: c.valor, origen: "colanta" }));
    (l.deducciones || []).filter((d) => /FOMENTO/i.test(d.concepto)).forEach((d) => conAjuste({ id: `col-${l.id}-fomento`, fecha: l.desde || l.hasta, hasta: l.hasta, categoria: "Cuotas y parafiscales", descripcion: `Cuota de fomento sem. ${l.semana}`, valor: d.valor, origen: "colanta" }));
  });
  const cc = cfgCostos();
  if (m <= hoy().slice(0, 7)) {
    (cc.fijos || []).forEach((f) => f.valor && filas.push({ id: `fijo-${f.id}-${m}`, fecha: m + "-01", categoria: f.categoria, descripcion: f.descripcion + " (fijo mensual)", valor: f.valor, origen: "fijo" }));
    if (cc.familiarMes && cc.incluirFamiliar) filas.push({ id: `familiar-${m}`, fecha: m + "-01", categoria: "Mano de obra", descripcion: "Trabajo familiar no pagado (valor estimado)", valor: cc.familiarMes, origen: "familiar" });
  }
  return filas.sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
}
function ventasMes(m) { return S.eventos.filter((e) => e.tipo === "venta" && e.valor && enMes(e.fecha, m)); }
function resumenMes(m) {
  const L = ingresoLecheMes(m), G = gastosMes(m), V = ventasMes(m);
  const gastos = G.reduce((s, g) => s + (g.valor || 0), 0), ventas = V.reduce((s, v) => s + v.valor, 0);
  const porCat = {}; G.forEach((g) => (porCat[g.categoria] = (porCat[g.categoria] || 0) + g.valor));
  const costoL = L.litros ? (gastos - ventas) / L.litros : null;
  return { m, ...L, G, V, gastos, ventas, porCat, utilidad: L.ingreso + ventas - gastos, costoL, precioL: L.litros ? L.ingreso / L.litros : null };
}

function vPlata() {
  const el = $("#v-plata");
  if (!puedeVerPlata()) { el.innerHTML = `<div class="empty">Esta sección es solo para el dueño de la finca.</div>`; return; }
  const r = resumenMes(mesPlata), cc = cfgCostos();
  const maxCat = Math.max(1, ...Object.values(r.porCat));
  const hist = []; for (let i = 5; i >= 0; i--) hist.push(resumenMes(mesMas(mesPlata, -i)));
  const util = r.utilidad, utilL = r.litros ? util / r.litros : null;
  const sinLecheAun = !r.litros && mesPlata === hoy().slice(0, 7) && S.entregas.length > 0;
  el.innerHTML = `
    <div class="row spread"><button class="btn ghost sm" id="pPrev" type="button" aria-label="Mes anterior">‹</button><h2>${nombreMes(mesPlata)}</h2><button class="btn ghost sm" id="pNext" type="button" aria-label="Mes siguiente" ${mesPlata >= hoy().slice(0, 7) ? "disabled" : ""}>›</button></div>
    <div class="kpis">
      <div class="kpi hero"><div><span class="eyebrow">Ganancia del mes</span><b class="num" style="color:var(${sinLecheAun ? "--fg" : util >= 0 ? "--ok" : "--bad"})">${sinLecheAun ? "–" : r.litros || r.gastos ? pesos(util) : "–"}</b><span class="small muted">${sinLecheAun ? `Todavía no hay leche registrada este mes (Colanta la liquida a la semana siguiente). Por ahora van ${pesos(r.gastos)} en gastos.` : utilL != null ? `${pesos(utilL)} por litro` : "Registre leche y gastos para calcularla"}</span></div>
        <button class="btn" id="pGasto" type="button">+ Gasto</button></div>
      <div class="kpi"><span class="eyebrow">Costo por litro</span><b>${r.costoL != null ? pesos(r.costoL) : "–"}</b><span class="small muted">${r.precioL ? `le pagan ${pesos(r.precioL)}` : "&nbsp;"}</span></div>
      <div class="kpi"><span class="eyebrow">Leche</span><b>${nf(r.litros)} L</b><span class="small muted">${pesos(r.ingreso)}${r.estimado ? " aprox." : ""}</span></div>
      <div class="kpi"><span class="eyebrow">Gastos</span><b>${pesos(r.gastos)}</b><span class="small muted">${r.G.length} registros</span></div>
      <div class="kpi"><span class="eyebrow">Venta de animales</span><b>${pesos(r.ventas)}</b><span class="small muted">${r.V.length ? r.V.length + " ventas" : "&nbsp;"}</span></div>
    </div>
    ${r.precioL && r.costoL != null ? `<div class="alerta ${r.costoL > r.precioL ? "bad" : r.costoL > r.precioL * 0.85 ? "" : "info"}"><span class="quien">${r.costoL > r.precioL ? "Está perdiendo plata con cada litro" : r.costoL > r.precioL * 0.85 ? "Margen apretado" : "Margen sano"}</span><span>Cada litro le cuesta ${pesos(r.costoL)} y se lo pagan a ${pesos(r.precioL)}. ${r.costoL > r.precioL ? "Revise abajo en qué se va la plata." : `Le quedan ${pesos(r.precioL - r.costoL)} por litro.`}</span></div>` : ""}
    ${panelRentabilidad()}
    ${S.animales.length ? `<details class="panel"><summary class="row spread" style="cursor:pointer"><b>Valor del ganado, precios y descarte</b><span class="small muted">ver</span></summary><div style="margin-top:10px">${panelMercado()}</div></details>` : ""}
    <div class="panel stack"><h3>En qué se va la plata</h3>
      ${Object.keys(r.porCat).length ? Object.entries(r.porCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => `<div><div class="row spread small"><span>${esc(c)}</span><b class="num">${pesos(v)} · ${nf((v / r.gastos) * 100)}%</b></div><div class="qbar"><i style="width:${(v / maxCat) * 100}%;background:var(--brand)"></i></div></div>`).join("")
      : `<p class="muted small">Sin gastos este mes. Las compras en Agrocolanta se suman solas al cargar la liquidación.</p>`}
    </div>
    <div class="panel stack"><div class="row spread"><h3>Gastos del mes</h3><button class="btn ghost sm" id="pFijos" type="button">Fijos y mano de obra</button></div>
      ${r.G.length ? `<div class="tablewrap"><table><tr><th>Fecha</th><th>Concepto</th><th class="r">Valor</th><th></th></tr>${r.G.map((g) => `<tr><td>${fmt(g.fecha)}</td><td>${esc(g.descripcion || g.categoria)}<br><span class="small muted">${esc(g.categoria)}${g.reparto || ""}${g.origen === "colanta" ? (g.editado ? " · de la liquidación, corregido" : " · de la liquidación") : g.origen === "fijo" ? " · fijo" : g.origen === "familiar" ? " · estimado" : ""}</span></td><td class="r">${pesos(g.valor)}</td><td>${g.origen === "manual" ? `<button class="btn ghost sm" type="button" data-g="${esc(g.id)}">Editar</button>` : g.origen === "colanta" ? `<button class="btn ghost sm" type="button" data-gc="${esc(g.id)}">Editar</button>` : ""}</td></tr>`).join("")}</table></div>` : `<p class="muted small">Nada registrado.</p>`}
      ${(() => { const ex = S.gastos.filter((g) => g.ajuste && g.excluido && enMes(g.fecha, mesPlata)); return ex.length ? `<div class="small muted">No se cuentan: ${ex.map((g) => `${esc(g.descripcion || "compra de la liquidación")} (${pesos(g.valor)}) <button class="btn ghost sm" type="button" data-gr="${esc(g.id)}">Volver a contar</button>`).join(" · ")}</div>` : ""; })()}
    </div>
    <div class="panel stack"><h3>Últimos 6 meses</h3>
      <div class="tablewrap"><table><tr><th>Mes</th><th class="r">Litros</th><th class="r">Costo/L</th><th class="r">Pagado/L</th><th class="r">Ganancia</th></tr>
      ${hist.map((h) => `<tr><td>${esc(nombreMes(h.m))}</td><td class="r">${nf(h.litros)}</td><td class="r">${h.costoL != null ? pesos(h.costoL) : "–"}</td><td class="r">${h.precioL ? pesos(h.precioL) : "–"}</td><td class="r" style="color:var(${h.utilidad >= 0 ? "--ok" : "--bad"})">${h.litros || h.gastos ? pesos(h.utilidad) : "–"}</td></tr>`).join("")}</table></div>
    </div>
    <div class="panel stack"><h3>¿Cuánto más le pagarían?</h3>
      <p class="muted small">Simule cómo cambia el precio por litro si mejora la calidad o certifica el hato.</p>
      <button class="btn ghost" id="pSim" type="button">Abrir simulador de pago</button>
    </div>
    <div class="panel stack"><h3>Precios del ganado</h3><p class="muted small">Referencia de Fedegán y lo que pagan en su zona.</p><button class="btn ghost" id="pPrecios" type="button">Ver precios</button></div>`;
  $("#pPrev").onclick = () => { mesPlata = mesMas(mesPlata, -1); vPlata(); };
  $("#pNext").onclick = () => { if (mesPlata < hoy().slice(0, 7)) { mesPlata = mesMas(mesPlata, 1); vPlata(); } };
  $("#pGasto").onclick = () => formGasto();
  $("#pFijos").onclick = formFijos;
  $("#pSim").onclick = formSimulador;
  const pc = $("#pControl"); if (pc) pc.onclick = formControlLechero;
  const hp = $("#hPrecios", el); if (hp) hp.onclick = formPrecios;
  $$(".panel .card[data-a]", el).forEach((b) => (b.onclick = () => detalle(b.dataset.a)));
  $$("tr[data-a]", el).forEach((tr) => (tr.onclick = () => hojaVida(tr.dataset.a)));
  $("#pPrecios").onclick = formPrecios;
  $$("[data-g]", el).forEach((b) => (b.onclick = () => formGasto(S.gastos.find((g) => g.id === b.dataset.g))));
  $$("[data-gc]", el).forEach((b) => (b.onclick = () => formGasto(r.G.find((g) => g.id === b.dataset.gc), {}, { colanta: true })));
  $$("[data-gr]", el).forEach((b) => (b.onclick = () => del("gastos", b.dataset.gr).then(() => { toast("Se vuelve a contar"); vPlata(); })));
}

function formGasto(g, pre = {}, opt = {}) {
  const x = { fecha: hoy(), categoria: CATS[0], ...pre, ...(g || {}) };
  if (x.total != null) x.valor = x.total;
  if (opt.colanta && !CATS.includes(x.categoria)) x.categoria = CATS[0];
  sheet(cab(opt.colanta ? "Gasto de la liquidación" : g ? "Editar gasto" : "Nuevo gasto") + (opt.colanta ? `<p class="small muted">Viene de la liquidación de Colanta${x.original != null && x.original !== x.valor ? ` (decía ${pesos(x.original)})` : ""}. Puede corregir el valor, la categoría o la descripción, o dejar de contarlo si no fue un gasto de la finca.</p>` : "") + `
    <form id="fG" class="stack">
      <div class="opciones">${CATS.map((c) => `<button type="button" class="chipbtn" data-c="${esc(c)}" aria-pressed="${x.categoria === c}">${esc(c)}</button>`).join("")}</div>
      <div class="grid2">
        <label class="f">Valor ($)<input class="big" id="gV" inputmode="numeric" value="${x.valor ? nf(x.valor) : ""}" placeholder="0" required></label>
        <label class="f">Fecha<input type="date" id="gF" value="${x.fecha}" max="${hoy()}"${opt.colanta ? " disabled" : ""}></label>
        <label class="f full">Descripción<input id="gD" value="${esc(x.descripcion || "")}" placeholder="Ej. 10 bultos de concentrado"></label>
        <label class="f full">¿Alcanza para varios meses? Hasta cuándo (opcional)<input type="date" id="gH" value="${esc(x.hasta || "")}"></label>
        <p class="small muted full" style="margin-top:-6px">Si pone la fecha en que se acaba (aunque sea aproximada), el gasto se reparte por días entre los meses. Cuando se acabe de verdad, toque "Se acabó hoy".</p>
        ${x.hasta && x.hasta > hoy() ? `<button class="btn ghost full" type="button" id="gAcabo">Se acabó hoy (${fmt(hoy())})</button>` : ""}
        ${S.potreros.length ? `<label class="f full">Potrero (opcional)<select id="gP"><option value="">Ninguno</option>${S.potreros.map((p) => `<option value="${esc(p.id)}"${x.potreroId === p.id ? " selected" : ""}>${esc(p.nombre)}</option>`).join("")}</select></label>` : ""}
      </div>
      <button class="btn" type="submit">Guardar gasto</button>
      ${opt.colanta ? `<button class="btn ghost" type="button" id="gExc">No contar este gasto</button>${x.editado ? `<button class="btn ghost" type="button" id="gOrig">Dejarlo como venía en la liquidación</button>` : ""}` : g ? `<button class="btn ghost" type="button" id="gDel">Eliminar</button>` : ""}
    </form>`, (s) => {
    let cat = x.categoria;
    $$("[data-c]", s).forEach((b) => (b.onclick = () => { cat = b.dataset.c; $$("[data-c]", s).forEach((y) => y.setAttribute("aria-pressed", y === b)); }));
    $("#gV", s).focus();
    $("#fG", s).onsubmit = (ev) => { ev.preventDefault();
      const valor = pint($("#gV", s).value); if (!valor) return toast("Escriba el valor del gasto");
      const p = $("#gP", s);
      const fch = opt.colanta ? g.fecha : $("#gF", s).value, hasta = $("#gH", s).value || null;
      if (hasta && hasta <= fch) return toast("La fecha hasta la que alcanza debe ser después de la compra");
      const rep = hasta ? { hasta } : {};
      if (opt.colanta) return guardarYcerrar(() => save("gastos", { id: g.id, ajuste: true, fecha: g.fecha, categoria: cat, descripcion: $("#gD", s).value.trim(), valor, potreroId: p && p.value ? p.value : null, ...rep }), hasta ? "Gasto repartido" : "Gasto corregido");
      guardarYcerrar(() => save("gastos", { id: g ? g.id : uid(), fecha: fch, categoria: cat, descripcion: $("#gD", s).value.trim(), valor, potreroId: p && p.value ? p.value : null, ...rep }), hasta ? "Gasto guardado y repartido" : "Gasto guardado");
    };
    const ac = $("#gAcabo", s); if (ac) ac.onclick = () => { $("#gH", s).value = hoy() > x.fecha ? hoy() : ""; $("#fG", s).requestSubmit ? $("#fG", s).requestSubmit() : $("#fG", s).dispatchEvent(new Event("submit", { cancelable: true })); };
    const ex = $("#gExc", s); if (ex) ex.onclick = function () { confirmar(this, "Toque otra vez: no se contará en los gastos", () => guardarYcerrar(() => save("gastos", { id: g.id, ajuste: true, excluido: true, fecha: g.fecha, descripcion: g.descripcion, valor: g.valor }), "Ese gasto ya no se cuenta")); };
    const og = $("#gOrig", s); if (og) og.onclick = () => guardarYcerrar(() => del("gastos", g.id), "Quedó como venía en la liquidación");
    const d = $("#gDel", s); if (d) d.onclick = function () { confirmar(this, "Toque otra vez para eliminar", () => guardarYcerrar(() => del("gastos", g.id), "Gasto eliminado")); };
  });
}

function formFijos() {
  const cc = cfgCostos(); const fijos = [...(cc.fijos || [])];
  const fila = (f, i) => `<div class="grid2" data-i="${i}" style="align-items:end">
      <label class="f">Concepto<input data-k="descripcion" value="${esc(f.descripcion || "")}" placeholder="Ej. Sueldo ordeñador"></label>
      <label class="f">Valor al mes<input data-k="valor" inputmode="numeric" value="${f.valor ? nf(f.valor) : ""}"></label>
      <label class="f full">Categoría<select data-k="categoria">${CATS.map((c) => `<option${c === (f.categoria || "Mano de obra") ? " selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
    </div>`;
  sheet(cab("Gastos fijos y mano de obra") + `
    <p class="muted small">Lo que paga igual todos los meses (sueldos, arriendo, energía). Se suma solo a cada mes, sin tener que registrarlo.</p>
    <form id="fF" class="stack">
      <div id="fFl" class="stack">${(fijos.length ? fijos : [{}]).map(fila).join("")}</div>
      <button class="btn ghost sm" type="button" id="fAdd">+ Otro gasto fijo</button>
      <div class="panel stack"><span class="eyebrow">Trabajo de la familia</span>
        <p class="small muted">Si usted o su familia ordeñan o trabajan en la finca sin sueldo, ese trabajo también cuesta. Póngale un valor mensual para que el costo por litro sea real.</p>
        <label class="f">Valor mensual estimado ($)<input id="fFam" inputmode="numeric" value="${cc.familiarMes ? nf(cc.familiarMes) : ""}" placeholder="Ej. 1.423.500 (un salario mínimo)"></label>
        <label class="row small"><input type="checkbox" id="fInc" style="width:auto;min-height:0" ${cc.incluirFamiliar ? "checked" : ""}> Incluirlo en el costo por litro</label>
      </div>
      <button class="btn" type="submit">Guardar</button>
    </form>`, (s) => {
    $("#fAdd", s).onclick = () => { $("#fFl", s).insertAdjacentHTML("beforeend", fila({}, $$("[data-i]", s).length)); };
    $("#fF", s).onsubmit = (ev) => { ev.preventDefault();
      const nuevos = $$("[data-i]", s).map((row, i) => ({ id: (fijos[i] && fijos[i].id) || uid(), descripcion: $('[data-k="descripcion"]', row).value.trim(), valor: pint($('[data-k="valor"]', row).value), categoria: $('[data-k="categoria"]', row).value })).filter((f) => f.descripcion && f.valor);
      guardarYcerrar(() => save("config", { ...cc, fijos: nuevos, familiarMes: pint($("#fFam", s).value), incluirFamiliar: $("#fInc", s).checked }), "Gastos fijos guardados");
    };
  });
}

/* Simulador: tabla del Ministerio (Res. 017 de 2012, cartilla 2024-2025, Región 1 trópico alto) ajustada con la última liquidación */
const TABLA_UFC = [[25, 165, 15], [50, 140, 15], [100, 113, 15], [150, 84, 10], [175, 52, 10], [200, 0, 0], [300, -29, 0], [400, -52, 0], [500, -84, 0], [600, -113, 0], [Infinity, -140, 0]];
const BONO_SANITARIO = 14.5; // por cada enfermedad (brucelosis, tuberculosis) y por BPG
const G_POR_PUNTO = 10.32; // gramos de sólidos por litro por cada punto de % (densidad de la leche)
const tramoUFC = (miles) => TABLA_UFC.find((t) => miles <= t[0]);
function baseSimulador() {
  const lq = [...S.liquidaciones].sort((a, b) => (a.hasta < b.hasta ? 1 : -1))[0];
  if (!lq || !lq.precioBase) return null;
  const cal = S.calidad.filter((q) => q.fecha <= lq.hasta && q.fecha > add(lq.hasta, -42) && q.solidos).sort((a, b) => (a.fecha < b.fecha ? -1 : 1));
  const stRef = lq.stRef || (cal.length ? avg(cal.map((q) => q.solidos)) : null);
  const ult = cal[cal.length - 1] || [...S.calidad].sort((a, b) => (a.fecha < b.fecha ? 1 : -1))[0] || {};
  if (!stRef) return null;
  const porGramo = lq.precioBase / (stRef * G_POR_PUNTO);
  const bon = lq.bonificaciones || [];
  const bUFC = (bon.find((b) => /BACTER|RECUENTO/i.test(b.concepto)) || {}).porLitro || 0;
  const bFrio = (bon.find((b) => /FR[IÍ]O/i.test(b.concepto)) || {}).porLitro || 0;
  const sanit = bon.filter((b) => /BRUCEL|TUBERC|HATO LIBRE|SANITAR/i.test(b.concepto));
  const bBPG = (bon.find((b) => /BPG|BUENAS PR/i.test(b.concepto)) || {}).porLitro || 0;
  const otras = bon.filter((b) => !/BACTER|RECUENTO|FR[IÍ]O|BRUCEL|TUBERC|HATO LIBRE|SANITAR|BPG|BUENAS PR/i.test(b.concepto)).reduce((s, b) => s + (b.porLitro || 0), 0);
  const ufcMiles = ult.ufc ? ult.ufc / 1000 : null;
  const t = ufcMiles != null ? tramoUFC(ufcMiles) : null;
  const factor = t && t[1] > 0 && bUFC > 0 ? bUFC / t[1] : 1;
  const factorFrio = t && t[2] > 0 && bFrio > 0 ? bFrio / t[2] : factor;
  return { lq, factorFrio, stRef, porGramo, bUFC, bFrio, nSanit: sanit.length, bBPG, otras, ufcMiles, factor, flete: lq.fleteLitro || 0, litrosSemana: lq.litros };
}
function precioSimulado(b, st, ufcMiles, bruc, tb, bpg) {
  const t = tramoUFC(ufcMiles);
  const base = st * G_POR_PUNTO * b.porGramo;
  const ufc = t[1] * b.factor, frio = t[2] * b.factorFrio;
  const sanit = ((bruc ? 1 : 0) + (tb ? 1 : 0)) * BONO_SANITARIO * b.factor, bp = bpg ? BONO_SANITARIO * b.factor : 0;
  return { base, ufc, frio, sanit, bp, otras: b.otras, total: base + ufc + frio + sanit + bp + b.otras - b.flete };
}
function formSimulador() {
  const b = baseSimulador();
  if (!b) return sheet(cab("Simulador de pago") + `<p class="muted">Cargue al menos una liquidación de Colanta en PDF (pestaña Leche) para poder simular con sus números reales.</p>`);
  const actual = precioSimulado(b, b.stRef, b.ufcMiles ?? 150, b.nSanit >= 1, b.nSanit >= 2, b.bBPG > 0);
  sheet(cab("Simulador de pago") + `
    <p class="small muted">Con su liquidación de la semana ${b.lq.semana} (${pesos(b.lq.precioPagado)} pagado por litro). Mueva los valores y vea cuánto cambiaría.</p>
    <div class="grid2">
      <label class="f">Sólidos totales (%)<input id="sST" inputmode="decimal" value="${nf(b.stRef, 2)}"></label>
      <label class="f">Bacterias (UFC miles/mL)<input id="sU" inputmode="numeric" value="${b.ufcMiles != null ? Math.round(b.ufcMiles) : ""}" placeholder="Ej. 129"></label>
    </div>
    <div class="stack small">
      <label class="row"><input type="checkbox" id="sB" style="width:auto;min-height:0" ${b.nSanit >= 1 ? "checked" : ""}> Hato libre de brucelosis (certificado ICA)</label>
      <label class="row"><input type="checkbox" id="sT" style="width:auto;min-height:0" ${b.nSanit >= 2 ? "checked" : ""}> Hato libre de tuberculosis (certificado ICA)</label>
      <label class="row"><input type="checkbox" id="sP" style="width:auto;min-height:0" ${b.bBPG > 0 ? "checked" : ""}> Certificado en Buenas Prácticas Ganaderas (BPG)</label>
    </div>
    <div class="opciones"><button type="button" class="chipbtn" data-e="ufc">Bajar bacterias a 40.000</button><button type="button" class="chipbtn" data-e="cert">Certificar hato libre y BPG</button><button type="button" class="chipbtn" data-e="st">+0,2 en sólidos</button></div>
    <div class="panel stack" id="sOut"></div>
    <p class="small muted">Tabla del Ministerio de Agricultura (Resolución 017 de 2012, valores 2024-2025, región 1), ajustada con lo que Colanta le pagó en su última liquidación. Colanta puede usar valores algo distintos; tómelo como estimado. Las células somáticas no aparecen como bonificación en su liquidación.</p>`, (s) => {
    const calc = () => {
      const st = pn($("#sST", s).value) || b.stRef, u = pn($("#sU", s).value) ?? b.ufcMiles ?? 150;
      const sim = precioSimulado(b, st, u, $("#sB", s).checked, $("#sT", s).checked, $("#sP", s).checked);
      const dif = sim.total - actual.total, sem = dif * b.litrosSemana;
      $("#sOut", s).innerHTML = `
        <div class="row spread"><span class="muted">Precio por litro estimado</span><b class="num" style="font-size:1.5rem">${pesos(sim.total)}</b></div>
        <div class="row spread"><span class="muted">Diferencia por litro</span><b class="num" style="color:var(${dif >= 0 ? "--ok" : "--bad"})">${dif >= 0 ? "+" : ""}${pesos(dif)}</b></div>
        <div class="tablewrap"><table>
          <tr><td>Por sólidos (${nf(st, 2)}%)</td><td class="r">${pesos(sim.base)}</td></tr>
          <tr><td>Bonificación por bacterias</td><td class="r">${pesos(sim.ufc)}</td></tr>
          <tr><td>Bonificación por frío</td><td class="r">${pesos(sim.frio)}</td></tr>
          <tr><td>Hato libre</td><td class="r">${pesos(sim.sanit)}</td></tr>
          <tr><td>BPG</td><td class="r">${pesos(sim.bp)}</td></tr>
          <tr><td>Otras bonificaciones de Colanta</td><td class="r">${pesos(sim.otras)}</td></tr>
          <tr><td>Flete</td><td class="r">−${pesos(b.flete)}</td></tr>
        </table></div>
        ${Math.abs(dif) >= 1 ? `<div class="alerta ${dif >= 0 ? "info" : "bad"}"><span class="quien">${dif >= 0 ? "Ganaría más" : "Ganaría menos"}</span><span>Con ${nf(b.litrosSemana)} litros a la semana: ${pesos(sem)} a la semana, ${pesos(sem * 4.33)} al mes y ${pesos(sem * 52)} al año.</span></div>` : ""}`;
    };
    ["#sST", "#sU"].forEach((id) => ($(id, s).oninput = calc)); ["#sB", "#sT", "#sP"].forEach((id) => ($(id, s).onchange = calc));
    $$("[data-e]", s).forEach((x) => (x.onclick = () => {
      if (x.dataset.e === "ufc") $("#sU", s).value = 40;
      if (x.dataset.e === "cert") { $("#sB", s).checked = true; $("#sT", s).checked = true; $("#sP", s).checked = true; }
      if (x.dataset.e === "st") $("#sST", s).value = nf((pn($("#sST", s).value) || b.stRef) + 0.2, 2);
      calc();
    }));
    calc();
  });
}

/* ---------- registro rápido: buscador de animales, varios a la vez, productos recordados ---------- */
function selectorAnimales(lista, { multi = false, sel = [], atajos = false } = {}) {
  const elegidos = new Set(sel.filter(Boolean));
  if (!multi && !elegidos.size && lista.length === 1) elegidos.add(lista[0].arete);
  const ordenada = [...lista].sort(porArete);
  const html = `<div class="selA">
    <input type="search" class="selQ" placeholder="Buscar por número o nombre" autocomplete="off" aria-label="Buscar animal">
    ${multi && atajos ? `<div class="opciones"><button type="button" class="chipbtn" data-at="ordeno">Todas en ordeño</button><button type="button" class="chipbtn" data-at="todo">Todo el hato</button><button type="button" class="chipbtn" data-at="nada">Ninguna</button></div>` : ""}
    <div class="selL">${ordenada.map((a) => `<button type="button" class="selI" data-a="${esc(a.arete)}" aria-pressed="${elegidos.has(a.arete)}"><span class="tag">${esc(a.arete)}</span> ${esc(a.nombre || "")}<span class="small muted">${esc(ESTADOS[a.estado] || "")}</span></button>`).join("")}</div>
    <div class="small muted selN"></div>
  </div>`;
  const api = {
    html,
    init(s) {
      const box = $(".selA", s), q = $(".selQ", box), cuenta = () => ($(".selN", box).textContent = multi ? `${elegidos.size} seleccionada${elegidos.size === 1 ? "" : "s"}` : elegidos.size ? `Elegida: ${[...elegidos][0]}` : "Toque un animal");
      const pintar = () => $$(".selI", box).forEach((b) => b.setAttribute("aria-pressed", elegidos.has(b.dataset.a)));
      q.oninput = () => { const t = q.value.trim().toLowerCase(); $$(".selI", box).forEach((b) => (b.hidden = !!t && !b.textContent.toLowerCase().includes(t))); const vis = $$(".selI", box).filter((b) => !b.hidden); if (!multi && vis.length === 1) { elegidos.clear(); elegidos.add(vis[0].dataset.a); pintar(); cuenta(); } };
      $$(".selI", box).forEach((b) => (b.onclick = () => { const a = b.dataset.a; if (multi) elegidos.has(a) ? elegidos.delete(a) : elegidos.add(a); else { elegidos.clear(); elegidos.add(a); } pintar(); cuenta(); }));
      $$("[data-at]", box).forEach((b) => (b.onclick = () => { elegidos.clear(); if (b.dataset.at === "ordeno") ordenada.filter((a) => a.estado === "lactancia").forEach((a) => elegidos.add(a.arete)); if (b.dataset.at === "todo") ordenada.forEach((a) => elegidos.add(a.arete)); pintar(); cuenta(); }));
      const primero = $(".selI[aria-pressed=true]", box); if (primero) primero.scrollIntoView && primero.scrollIntoView({ block: "nearest" });
      cuenta();
    },
    get: () => [...elegidos],
  };
  return api;
}
const cfgProd = () => ({ lista: {}, ...(S.config.find((c) => c.id === "productos") || {}), id: "productos" });
const prodKey = (n) => String(n || "").trim().toLowerCase();
function datalistProductos(tipo) { return `<datalist id="prodList">${Object.values(cfgProd().lista).filter((p) => !tipo || p.tipo === tipo).map((p) => `<option value="${esc(p.nombre)}">${p.retiroDias != null ? esc(p.retiroDias + " días de retiro") : ""}</option>`).join("")}</datalist>`; }
async function recordarProducto(nombre, tipo, retiroDias) {
  if (!nombre) return; const c = cfgProd(), k = prodKey(nombre);
  const prev = c.lista[k] || {};
  await save("config", { ...c, lista: { ...c.lista, [k]: { nombre: prev.nombre || nombre.trim(), tipo, retiroDias: retiroDias ?? prev.retiroDias ?? null, usos: (prev.usos || 0) + 1 } } });
}

/* ---------- registro por voz ---------- */
const NUM_PAL = { cero: 0, un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90, cien: 100, ciento: 100, doscientos: 200, trescientos: 300, cuatrocientos: 400, quinientos: 500, seiscientos: 600, setecientos: 700, ochocientos: 800, novecientos: 900 };
const sinTildes = (t) => t.normalize("NFD").replace(/[̀-ͯ]/g, "");
function palabrasANumeros(t) {
  return t.replace(/\b((?:(?:cero|un|uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieciseis|diecisiete|dieciocho|diecinueve|veinte|veintiuno|veintidos|veintitres|veinticuatro|veinticinco|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|ciento|doscientos|trescientos|cuatrocientos|quinientos|seiscientos|setecientos|ochocientos|novecientos|mil)(?:\s+y\s+|\s+)?)+)\b/g, (m) => {
    const ws = m.trim().split(/\s+/).filter((w) => w !== "y"); let total = 0, parcial = 0;
    for (const w of ws) { if (w === "mil") { total += (parcial || 1) * 1000; parcial = 0; } else if (NUM_PAL[w] != null) parcial += NUM_PAL[w]; }
    return String(total + parcial) + " ";
  });
}
function plata(t) {
  const re = /(\bpor\s+|\$\s*)?(\d[\d.,]*)\s*(millones|millon|mil|lucas|barras)?(\s*pesos)?/g; let m, mejor = null;
  while ((m = re.exec(t))) {
    let n = parseFloat(m[2].replace(/\./g, "").replace(",", ".")); if (isNaN(n)) continue;
    if (/mill|barras/.test(m[3] || "")) n *= 1e6; else if (/mil|lucas/.test(m[3] || "")) n *= 1000;
    const puntos = (m[1] ? 2 : 0) + (m[3] || m[4] ? 2 : 0) + (n >= 1000 ? 1 : 0);
    if (!mejor || puntos > mejor.p || (puntos === mejor.p && n > mejor.n)) mejor = { n, p: puntos };
  }
  return mejor ? Math.round(mejor.n) : null;
}
function animalesEnTexto(t) {
  const out = new Set();
  const re = /\b(?:la|el|vaca|novilla|ternera|ternero|toro|numero|res|a la|de la)\s+(\d{1,6})\b/g; let m;
  while ((m = re.exec(t))) { const a = S.animales.find((x) => mismoArete(x.arete, m[1])); if (a) out.add(a.arete); }
  S.animales.forEach((a) => { for (const n of [a.nombre, /\D/.test(a.arete) ? a.arete : ""]) if (n && n.length > 2 && new RegExp("(^|[^a-z0-9])" + sinTildes(n.toLowerCase()).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^a-z0-9]|$)").test(t)) out.add(a.arete); });
  { (t.match(/\b\d{1,6}\b(?!\s*(?:mes|dia|litro|kilo|kg|cm|centimetro|mil|peso|hora|semana|%|ml|cc|bulto))/g) || []).forEach((n) => { const a = S.animales.find((x) => mismoArete(x.arete, n)); if (a) out.add(a.arete); }); }
  return [...out];
}
function despuesDe(t, palabras, corta = /\b(por|durante|retiro|dias|dia|a la|al|la vaca|con un)\b|[,.]/) {
  const m = new RegExp("\\b(?:" + palabras + ")\\s+(.+)").exec(t); if (!m) return "";
  return m[1].split(corta)[0].trim();
}
function parseVoz(texto) {
  const cifras = (x) => x.replace(/(\d+(?:[.,]\d+)?)\s*(millones|millon)\b/g, (m, n) => String(Math.round(pn(n) * 1e6))).replace(/(\d+(?:[.,]\d+)?)\s*(mil|lucas)\b/g, (m, n) => String(Math.round(pn(n) * 1000)));
  const t = palabrasANumeros(cifras(sinTildes(texto.toLowerCase()))).replace(/\s+/g, " ").trim();
  const frases = t.split(/\s*(?:\.|;|\by tambien\b|\bademas\b)\s*/).filter(Boolean);
  const acciones = [];
  for (const f of frases) {
    const an = animalesEnTexto(f), todas = /\b(todas|todo el hato|todos)\b/.test(f);
    const dias = (/(\d+)\s*dias?\s*(?:de\s*)?retiro/.exec(f) || /retiro\s*(?:de\s*)?(\d+)\s*dias?/.exec(f) || [])[1];
    if (/\b(compr|pagu|pague|gast|pagamos)/.test(f) && plata(f)) {
      const cat = /concentrad|bulto|purina|alimento/.test(f) ? "Concentrado y sales" : /\bsal\b|sales|mineral/.test(f) ? "Concentrado y sales" : /droga|drogueria|medic|veterinari|antibi|vacuna/.test(f) ? "Medicamentos y veterinario" : /pajilla|insemin|semen/.test(f) ? "Inseminación y genética" : /jornal|sueldo|ordenador|trabajador|pago al/.test(f) ? "Mano de obra" : /abono|urea|fertiliz|cal agricola|semilla/.test(f) ? "Fertilizantes y potreros" : /gasolina|acpm|luz|energia|agua|planta/.test(f) ? "Combustible, energía y agua" : /arriendo/.test(f) ? "Arriendo" : /arregl|repuest|manguera|cerca|alambre/.test(f) ? "Mantenimiento y equipos" : "Otros";
      acciones.push({ tipo: "gasto", valor: plata(f), categoria: cat, descripcion: capital(texto.trim()).slice(0, 80) }); continue;
    }
    if (an.length === 1 && /(\d+(?:[.,]\d+)?)\s*litros/.test(f) && !/(entreg|tanque)/.test(f)) { acciones.push({ tipo: "leche", animales: an, litros: pn(/(\d+(?:[.,]\d+)?)\s*litros/.exec(f)[1]) }); continue; }
    if (!an.length && /(entreg|litros|leche del dia|tanque)/.test(f)) {
      const l = (/(\d+(?:[.,]\d+)?)\s*litros/.exec(f) || /(?:entreg\w*|tanque)\D*(\d+(?:[.,]\d+)?)/.exec(f) || [])[1];
      if (l) { acciones.push({ tipo: "entrega", litros: pn(l), turno: /tarde/.test(f) ? "pm" : "am" }); continue; }
    }
    if (/(antibi|tratamiento|tratad|inyect|aplic|medic|penicil|oxitetra|intramam|curamos|cure)/.test(f) && !/vacun|purg|desparasit/.test(f)) {
      let producto = despuesDe(f, "con|le aplicamos|aplicamos|aplique|inyectamos|le pusimos|le puse");
      if (!producto && /antibi/.test(f)) producto = ("antibiotico " + despuesDe(f, "antibiotico")).trim();
      producto = producto.replace(/(\s+\d+)+\s*$/, "").replace(/^(un|una|el|la)\s+/, "").replace(/antibiotico/g, "antibiótico").trim();
      acciones.push({ tipo: "tratamiento", animales: an, producto: capital(producto), retiroDias: dias ? Number(dias) : null, causa: /mastitis|ubre|cuarto/.test(f) ? "Mastitis" : /coj|pata|pezu/.test(f) ? "Cojera" : /diarrea/.test(f) ? "Diarrea" : /neumon|tos/.test(f) ? "Respiratorio" : "" }); continue;
    }
    if (/(vacun|purg|desparasit|ivermectina|aftosa|brucel|vitamin)/.test(f)) {
      const producto = /aftosa/.test(f) ? "Aftosa" : /brucel/.test(f) ? "Brucelosis" : despuesDe(f, "con|contra|vacunamos|purgamos|desparasitamos") || (/purg|desparasit/.test(f) ? "Purgante" : "Vacuna");
      acciones.push({ tipo: "vacuna", animales: todas ? activos().map((a) => a.arete) : an, producto: capital(producto), todas }); continue;
    }
    if (/(pario|parto|nacio|nacimiento|tuvo cria|tuvo un|tuvo una)/.test(f)) {
      const cria = (/cria\s*(?:numero\s*)?(\d+)/.exec(f) || [])[1];
      acciones.push({ tipo: "parto", animales: an.filter((a) => a !== cria), sexo: /(macho|torito|ternero\b)/.test(f) ? "M" : /(hembra|ternera|novillita)/.test(f) ? "H" : null, cria: cria || null }); continue;
    }
    if (/(servicio|servimos|insemin|monto|monta|pajilla|la cubrio|la cargo)/.test(f)) {
      const tr = an.find((x) => toros().some((t) => t.arete === x)); const metodo = /(insemin|pajilla)/.test(f) ? "ia" : /(mont|cubri|toro)/.test(f) ? "monta" : null;
      acciones.push({ tipo: "servicio", animales: an.filter((x) => x !== tr), toro: tr || null, metodo, nota: capital(despuesDe(f, "con|pajilla|toro") ? (/pajilla/.test(f) ? "Pajilla " : /toro/.test(f) ? "Toro " : "") + despuesDe(f, "con|pajilla|toro") : "") }); continue;
    }
    if (/(prenad|cargad|\bcarga\b|vacia|no quedo|palp)/.test(f)) {
      const VAC = /(vacia|no quedo|no esta (?:prenad|cargad))/, PRE = /(prenad|cargad|\bcarga\b|quedo)/;
      const pos = an.map((ar) => { const a = S.animales.find((x) => x.arete === ar); const cands = [sinTildes(ar.toLowerCase()), /^\d+$/.test(ar) ? String(Number(ar)) : "", a && a.nombre ? sinTildes(a.nombre.toLowerCase()) : ""].filter(Boolean); let i = -1; for (const c of cands) { const m = new RegExp("(^|[^a-z0-9])" + c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^a-z0-9]|$)").exec(f); if (m) { i = m.index; break; } } return { ar, i: Math.max(0, i) }; }).sort((x, y) => x.i - y.i);
      const res = pos.map((p, k) => { const tr = f.slice(p.i, k + 1 < pos.length ? pos[k + 1].i : undefined); return { ar: p.ar, r: VAC.test(tr) ? "vacia" : PRE.test(tr) ? "prenez" : null, meses: +((/(\d+)\s*mes/.exec(tr) || [])[1]) || null }; });
      for (let k = res.length - 2; k >= 0; k--) if (!res[k].r && res[k + 1].r) { res[k].r = res[k + 1].r; res[k].meses = res[k].meses || res[k + 1].meses; }
      for (let k = 1; k < res.length; k++) if (!res[k].r) res[k].r = res[k - 1].r;
      if (!res.length) acciones.push({ tipo: VAC.test(f) ? "vacia" : "prenez", animales: [], dudoso: !VAC.test(f) && !PRE.test(f) });
      res.forEach((x) => acciones.push({ tipo: x.r || "prenez", animales: [x.ar], meses: x.r === "prenez" ? x.meses : null, dudoso: !x.r }));
      continue;
    }
    if (/\bcelo\b|caliente de celo|esta alborotada/.test(f)) { acciones.push({ tipo: "celo", animales: an }); continue; }
    if (/(secamos|secar|la seque|secada|se seco)/.test(f)) { acciones.push({ tipo: "secado", animales: an }); continue; }
    if (/(centimetros|cm\b|pecho|cinta)/.test(f)) { const cm = (/(\d+(?:[.,]\d+)?)\s*(?:centimetros|cm)/.exec(f) || [])[1]; if (cm) { acciones.push({ tipo: "peso", animales: an, cm: pn(cm) }); continue; } }
    if (/(pesa|peso|kilos|kg)/.test(f)) { const kg = (/(\d+(?:[.,]\d+)?)\s*(?:kilos|kg)/.exec(f) || [])[1]; if (kg) { acciones.push({ tipo: "peso", animales: an, kg: pn(kg) }); continue; } }
    const obs = /(ubre|cuarto).*(calient|hinchad|dura)|(calient|hinchad).*(ubre|cuarto)/.test(f) ? "Ubre caliente o hinchada" : /grumo|leche con sangre|leche aguada|cortada/.test(f) ? "Leche con grumos" : /(bajo|bajando|poca).*(leche)|leche.*(bajo|menos)/.test(f) ? "Bajó la leche" : /coj|renque/.test(f) ? "Cojea" : /no come|no quiere comer|desganada/.test(f) ? "No come bien" : null;
    if (obs) { acciones.push({ tipo: "obs", animales: an, obs }); continue; }
    acciones.push({ tipo: "nada", texto: f });
  }
  return acciones;
}
const NOMBRE_ACCION = { entrega: "Leche entregada", tratamiento: "Tratamiento", vacuna: "Vacuna o purga", parto: "Parto", servicio: "Monta o inseminación", prenez: "Palpación: cargada", leche: "Control lechero", vacia: "Palpación: vacía", celo: "Celo", secado: "Secado", peso: "Peso", obs: "Observación", gasto: "Gasto", nada: "No entendí" };
function accionCompleta(a) {
  if (a.tipo === "nada") return false;
  if (a.tipo === "entrega") return a.litros > 0;
  if (a.tipo === "gasto") return a.valor > 0;
  if (a.tipo === "parto") return a.animales.length === 1 && a.cria && a.sexo;
  if (a.tipo === "tratamiento") return a.animales.length > 0 && a.retiroDias != null;
  if (a.dudoso) return false;
  return a.animales && a.animales.length > 0;
}
function resumenAccion(a) {
  const quien = a.animales && a.animales.length ? (a.animales.length > 4 ? `${a.animales.length} animales` : a.animales.join(", ")) : "¿cuál animal?";
  switch (a.tipo) {
    case "entrega": return `${nf(a.litros)} L en la ${a.turno === "pm" ? "tarde" : "mañana"}, hoy`;
    case "gasto": return `${pesos(a.valor)} · ${a.categoria}`;
    case "tratamiento": return `${quien} · ${a.producto || "producto sin nombre"} · ${a.retiroDias != null ? a.retiroDias + " días de retiro" : "¿días de retiro?"}${a.causa ? " · " + a.causa : ""}`;
    case "vacuna": return `${quien} · ${a.producto}`;
    case "parto": return `${quien} · ${a.sexo === "M" ? "macho" : a.sexo === "H" ? "hembra" : "¿macho o hembra?"} · ${a.cria ? "cría " + a.cria : "¿número de la cría?"}`;
    case "leche": return `${quien} · ${nf(a.litros, 1)} L en el día`;
    case "prenez": return a.dudoso ? `${quien} · ¿cargada o vacía?` : `${quien}${a.meses ? " · " + mesesTxt(a.meses) : ""}`;
    case "servicio": return `${quien} · ${a.metodo === "ia" ? "inseminación" : a.metodo === "monta" ? "monta" : "servicio"}${a.toro ? " con el toro " + a.toro : ""}${a.nota && !a.toro ? " · " + a.nota : ""}`;
    case "peso": return `${quien} · ${a.kg ? nf(a.kg) + " kg" : nf(a.cm) + " cm de pecho (≈ " + nf(pesoCinta(a.cm)) + " kg)"}`;
    case "obs": return `${quien} · ${a.obs}`;
    case "nada": return `"${a.texto}"`;
    default: return quien;
  }
}
async function ejecutarAccion(a) {
  const f = hoy();
  if (a.tipo === "entrega") {
    const ex = S.entregas.find((e) => e.fecha === f) || { id: f, fecha: f, am: null, pm: null, nota: "" };
    const n = { ...ex, [a.turno]: a.litros }; n.litros = Math.round(((n.am || 0) + (n.pm || 0)) * 10) / 10; delete n.fuente;
    return save("entregas", n);
  }
  if (a.tipo === "gasto") return save("gastos", { id: uid(), fecha: f, categoria: a.categoria, descripcion: a.descripcion, valor: a.valor });
  if (a.tipo === "parto") {
    const m = S.animales.find((x) => x.arete === a.animales[0]);
    await save("animales", { id: slug(a.cria), arete: a.cria, nombre: "", sexo: a.sexo, raza: m.raza || "", nacimiento: f, estado: "ternera", madre: m.arete, origen: "nacida" });
    await save("eventos", { id: uid(), arete: m.arete, tipo: "parto", fecha: f, cria: a.cria, nota: "Registrado por voz" });
    return save("animales", { ...m, estado: "lactancia" });
  }
  for (const ar of a.animales) {
    const an = S.animales.find((x) => x.arete === ar); if (!an) continue;
    if (a.tipo === "tratamiento") await save("eventos", { id: uid(), arete: ar, tipo: "tratamiento", fecha: f, producto: a.producto, retiroDias: a.retiroDias, retiroHasta: a.retiroDias != null ? add(f, a.retiroDias) : null, nota: [a.causa, "por voz"].filter(Boolean).join(" · ") });
    else if (a.tipo === "vacuna") await save("eventos", { id: uid(), arete: ar, tipo: "vacuna", fecha: f, producto: a.producto, nota: "por voz" });
    else if (a.tipo === "obs") await save("eventos", { id: uid(), arete: ar, tipo: "obs", obs: a.obs, fecha: f, nota: "por voz" });
    else if (a.tipo === "peso") { const kg = a.kg || pesoCinta(a.cm); await save("animales", { ...an, peso: kg, pesoFecha: f, pesoMetodo: a.kg ? "bascula" : "cinta" }); await save("eventos", { id: uid(), arete: ar, tipo: "peso", fecha: f, kg, nota: a.cm ? `Cinta: ${nf(a.cm)} cm` : "" }); }
    else if (a.tipo === "leche") await save("eventos", { id: uid(), arete: ar, tipo: "leche", fecha: f, litros: a.litros, nota: "por voz" });
    else if (a.tipo === "servicio") await save("eventos", { id: uid(), arete: ar, tipo: "servicio", fecha: f, metodo: a.metodo || "monta", ...(a.toro ? { toro: a.toro } : {}), nota: (a.toro ? "" : a.nota) || "por voz" });
    else { await save("eventos", { id: uid(), arete: ar, tipo: a.tipo, fecha: f, nota: a.nota || "por voz", ...(a.tipo === "prenez" && a.meses ? { meses: a.meses } : {}) }); if (a.tipo === "secado") await save("animales", { ...an, estado: "seca" }); }
  }
  if (a.tipo === "tratamiento") await recordarProducto(a.producto, "tratamiento", a.retiroDias);
  if (a.tipo === "vacuna") await recordarProducto(a.producto, "vacuna", null);
}
function completarAccion(a) {
  const ar = a.animales && a.animales[0];
  if (a.tipo === "entrega") return formEntrega(null, { [a.turno]: a.litros });
  if (a.tipo === "gasto") return formGasto(null, { valor: a.valor, categoria: a.categoria, descripcion: a.descripcion });
  if (a.tipo === "parto") return formNacimiento(ar, { sexo: a.sexo, cria: a.cria });
  if (a.tipo === "obs") return formObs(ar, a.obs);
  if (a.tipo === "leche") return formControlLechero();
  if (a.tipo === "peso") { const an = S.animales.find((x) => x.arete === ar); return an ? formPeso(an) : toast("Diga el número del animal"); }
  if (["tratamiento", "vacuna", "servicio", "prenez", "vacia", "celo", "secado"].includes(a.tipo)) return formEvento(a.tipo === "vacia" ? "prenez" : a.tipo, ar, { animales: a.animales, producto: a.producto, retiroDias: a.retiroDias, nota: a.causa || a.nota, metodo: a.metodo, toro: a.toro, meses: a.meses, resultado: a.tipo === "vacia" ? "vacia" : null });
  abrirVoz();
}
let reconocedor = null;
function abrirVoz() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  sheet(cab("Registrar hablando") + `
    <p class="small muted">Ejemplos: <i>"La 104 recibió antibiótico intramamario, 4 días de retiro"</i> · <i>"Entregamos 430 litros"</i> · <i>"Vacunamos todas contra aftosa"</i> · <i>"La 105 está en celo"</i> · <i>"Compré 10 bultos de concentrado por 720 mil"</i> · <i>"Hoja de vida de la 104"</i> · <i>"La 104 cargada de dos meses, la 105 vacía"</i></p>
    ${SR ? `<button class="btn block" type="button" id="vMic">🎙 Tocar y hablar</button>` : `<p class="small">Este celular no permite el dictado dentro de la app. Use el micrófono del teclado en la caja de abajo.</p>`}
    <label class="f">Lo que dijo (puede corregirlo)<textarea id="vTxt" rows="3" style="font:inherit;font-size:16px;color:var(--fg);background:var(--bg);border:1px solid var(--line);border-radius:9px;padding:11px 12px;width:100%" placeholder="Hable o escriba aquí"></textarea></label>
    <button class="btn ghost block" type="button" id="vOk">Entender</button>
    <div id="vRes" class="stack"></div>`, (s) => {
    const txt = $("#vTxt", s), mic = $("#vMic", s);
    const entender = () => {
      if (!txt.value.trim()) return;
      const pide = buscarAnimalDicho(txt.value);
      if (pide) { hojaVida(pide); return; }
      const acc = parseVoz(txt.value || "").map((a) => (a.tipo === "gasto" && !puedeVerPlata() ? { tipo: "nada", texto: "Los gastos los registra el dueño" } : a));
      $("#vRes", s).innerHTML = acc.map((a, i) => `<div class="panel stack"><div class="row spread"><b>${NOMBRE_ACCION[a.tipo]}</b>${a.tipo === "nada" ? "" : accionCompleta(a) ? '<span class="chip pren">Listo</span>' : '<span class="chip seca">Falta un dato</span>'}</div><span class="small">${esc(resumenAccion(a))}</span>
        ${a.tipo === "nada" ? `<span class="small muted">Intente decirlo de otra forma o use el botón +.</span>` : `<div class="row">${accionCompleta(a) ? `<button class="btn sm" type="button" data-ok="${i}">Guardar</button>` : ""}<button class="btn ghost sm" type="button" data-ed="${i}">${accionCompleta(a) ? "Corregir" : "Completar"}</button></div>`}</div>`).join("") +
        (acc.filter(accionCompleta).length > 1 ? `<button class="btn" type="button" id="vTodo">Guardar todo (${acc.filter(accionCompleta).length})</button>` : "");
      $$("[data-ok]", s).forEach((b) => (b.onclick = () => guardarYcerrar(() => ejecutarAccion(acc[b.dataset.ok]), "Guardado: " + NOMBRE_ACCION[acc[b.dataset.ok].tipo])));
      $$("[data-ed]", s).forEach((b) => (b.onclick = () => completarAccion(acc[b.dataset.ed])));
      const todo = $("#vTodo", s); if (todo) todo.onclick = () => guardarYcerrar(async () => { for (const a of acc.filter(accionCompleta)) await ejecutarAccion(a); }, "Registros guardados");
    };
    $("#vOk", s).onclick = entender;
    if (mic) mic.onclick = () => {
      try { if (reconocedor) reconocedor.abort(); } catch (e) {}
      const r = new SR(); reconocedor = r; r.lang = "es-CO"; r.interimResults = true; r.continuous = false;
      mic.textContent = "Escuchando… hable ahora"; mic.disabled = true;
      let final = "";
      r.onresult = (ev) => { let parcial = ""; for (let i = ev.resultIndex; i < ev.results.length; i++) { const x = ev.results[i]; x.isFinal ? (final += x[0].transcript + " ") : (parcial += x[0].transcript); } txt.value = (final + parcial).trim(); };
      r.onerror = (ev) => { toast(ev.error === "not-allowed" ? "Permita el micrófono para hablarle a la app" : ev.error === "network" ? "El dictado necesita señal. Use el micrófono del teclado." : "No se escuchó bien, intente otra vez"); };
      r.onend = () => { mic.textContent = "🎙 Tocar y hablar"; mic.disabled = false; reconocedor = null; if (txt.value.trim()) entender(); };
      try { r.start(); } catch (e) { mic.disabled = false; mic.textContent = "🎙 Tocar y hablar"; }
    };
  });
}

/* ---------- avisos en el celular ---------- */
function calcularAvisos() {
  const h = hoy(), desde = add(h, -3), hasta = add(h, 30), out = [];
  const push = (id, fecha, titulo, cuerpo) => { if (fecha >= desde && fecha <= hasta) out.push({ id, fecha, titulo, cuerpo }); };
  for (const an of S.animales) {
    if (an.estado === "vendida") continue;
    const nom = an.arete + (an.nombre ? " " + an.nombre : "");
    const r = retiro(an.arete); if (r) push(`ret-${an.arete}-${r.retiroHasta}`, add(r.retiroHasta, 1), `${nom}: ya puede entregar su leche`, `Terminó el retiro de ${r.producto || "su tratamiento"}.`);
    if (["toro", "ternera"].includes(an.estado)) continue;
    const c = ciclo(an);
    if (c.fpp) {
      push(`pp3-${an.arete}-${c.fpp}`, add(c.fpp, -3), `${nom}: parto en 3 días`, `Fecha probable: ${fmt(c.fpp)}. Tenga listo el potrero de maternidad.`);
      push(`pp-${an.arete}-${c.fpp}`, c.fpp, `${nom}: hoy es la fecha probable de parto`, "Vigílela y registre el parto en la app.");
      if (an.estado === "lactancia") push(`sec-${an.arete}-${c.fpp}`, add(c.fpp, -SECADO), `${nom}: toca secarla`, `Faltan ${SECADO} días para el parto.`);
    } else if (c.ultServ && (!c.ultParto || c.ultServ.fecha > c.ultParto)) {
      push(`celo-${an.arete}-${c.ultServ.fecha}`, add(c.ultServ.fecha, 21), `${nom}: vigile si repite celo`, "Hoy se cumplen 21 días del servicio.");
      push(`dx-${an.arete}-${c.ultServ.fecha}`, add(c.ultServ.fecha, 40), `${nom}: diagnóstico de preñez`, "Ya puede programar palpación o ecografía.");
    }
  }
  estadoPotreros().forEach((p) => { if (p.estado === "descanso" && p.listoEn != null) push(`pot-${p.id}-${p.listoFecha}`, p.listoFecha, `Potrero ${p.nombre} listo`, `Cumplió ${p.descanso} días de descanso.`); });
  return out.sort((a, b) => (a.fecha < b.fecha ? -1 : 1));
}
async function guardarAvisos() {
  if (memOnly) return;
  const lista = calcularAvisos(), viejo = S.config.find((c) => c.id === "avisos");
  if (viejo && JSON.stringify(viejo.lista) === JSON.stringify(lista)) return;
  await save("config", { id: "avisos", lista, calculado: new Date().toISOString() });
}
async function estadoAvisos() {
  const soporta = "Notification" in window && "serviceWorker" in navigator;
  let periodico = false, registrado = false;
  try { const reg = await navigator.serviceWorker.ready; periodico = "periodicSync" in reg; if (periodico) registrado = (await reg.periodicSync.getTags()).includes("hc-avisos"); } catch (e) {}
  return { soporta, permiso: soporta ? Notification.permission : "denied", periodico, registrado };
}
async function activarAvisos() {
  if (!("Notification" in window)) return toast("Este celular no permite avisos de esta app");
  const p = await Notification.requestPermission();
  if (p !== "granted") { toast("Sin permiso no se pueden mostrar avisos"); return render(); }
  try {
    const reg = await navigator.serviceWorker.ready;
    if ("periodicSync" in reg) {
      const st = await navigator.permissions.query({ name: "periodic-background-sync" }).catch(() => ({ state: "granted" }));
      if (st.state === "granted") await reg.periodicSync.register("hc-avisos", { minInterval: 12 * 60 * 60 * 1000 });
    }
  } catch (e) {}
  await guardarAvisos(); toast("Avisos activados"); render();
}
async function probarAviso() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const prox = calcularAvisos().find((a) => a.fecha >= hoy());
    await reg.showNotification(prox ? prox.titulo : "Hato Claro", { body: prox ? `${fmt(prox.fecha)} · ${prox.cuerpo}` : "Así le llegarán los avisos de partos, secados y retiros.", icon: "icons/icon-192.png", badge: "icons/icon-192.png", tag: "prueba" });
  } catch (e) { toast("No se pudo mostrar el aviso de prueba"); }
}

/* ---------- potreros: mapa, rotación y descanso ---------- */
const PASTOS = ["Kikuyo", "Kikuyo con raigrás", "Raigrás", "Pasto azul (orchoro)", "Avena forrajera", "Trébol y gramíneas", "Otro"];
const DESCANSO_DEF = 40, OCUPA_DEF = 3;
let leafletProm = null;
function cargarLeaflet() {
  if (window.L && window.L.map) return Promise.resolve(window.L);
  if (leafletProm) return leafletProm;
  leafletProm = new Promise((res, rej) => {
    const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "vendor/leaflet/leaflet.css"; document.head.appendChild(css);
    const sc = document.createElement("script"); sc.src = "vendor/leaflet/leaflet.js";
    sc.onload = () => res(window.L); sc.onerror = () => { leafletProm = null; rej(new Error("sin mapa")); };
    document.head.appendChild(sc);
  });
  return leafletProm;
}
function capaSatelite(L) {
  return L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "Imágenes © Esri, Maxar, Earthstar Geographics" });
}
function areaHa(coords) {
  if (!coords || coords.length < 3) return null;
  const R = 6378137, rad = Math.PI / 180; let a = 0;
  for (let i = 0; i < coords.length; i++) {
    const [la1, lo1] = coords[i], [la2, lo2] = coords[(i + 1) % coords.length];
    a += (lo2 - lo1) * rad * (2 + Math.sin(la1 * rad) + Math.sin(la2 * rad));
  }
  return Math.abs((a * R * R) / 2) / 10000;
}
function distM(a, b) { const R = 6371000, rad = Math.PI / 180, dLa = (b[0] - a[0]) * rad, dLo = (b[1] - a[1]) * rad; const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
const ocupAbiertas = () => S.ocupaciones.filter((o) => !o.salida);
function estadoPotreros() {
  const h = hoy();
  return S.potreros.map((p) => {
    const descanso = p.descanso || DESCANSO_DEF, ocupaMax = p.ocupaMax || OCUPA_DEF;
    const abiertas = S.ocupaciones.filter((o) => o.potreroId === p.id && !o.salida);
    const cerradas = S.ocupaciones.filter((o) => o.potreroId === p.id && o.salida).sort((a, b) => (a.salida < b.salida ? 1 : -1));
    const gastos90 = S.gastos.filter((g) => g.potreroId === p.id && g.fecha >= add(h, -90)).reduce((s, g) => s + g.valor, 0);
    const base = { ...p, descanso, ocupaMax, gastos90 };
    if (abiertas.length) {
      const entrada = abiertas.map((o) => o.entrada).sort()[0];
      const animales = [...new Set(abiertas.flatMap((o) => o.animales || []))];
      return { ...base, estado: "ocupado", dias: diff(h, entrada), entrada, animales, grupos: abiertas.map((o) => o.grupo).filter(Boolean), carga: p.area ? animales.length / p.area : null };
    }
    if (cerradas.length) {
      const salida = cerradas[0].salida, dias = diff(h, salida);
      return { ...base, estado: dias >= descanso ? "listo" : "descanso", dias, salida, listoFecha: add(salida, descanso), listoEn: Math.max(0, descanso - dias) };
    }
    return { ...base, estado: "sinuso" };
  });
}
const ESTADO_POT = { ocupado: ["Con ganado", "lact"], listo: ["Listo para entrar", "pren"], descanso: ["Descansando", "seca"], sinuso: ["Sin registro", ""] };
const COLOR_POT = { ocupado: "#2f6fa8", listo: "#2c7a3f", descanso: "#c98a1a", sinuso: "#8a8f86" };
function alertasPotreros() {
  const out = [], est = estadoPotreros();
  est.filter((p) => p.estado === "ocupado" && p.dias > p.ocupaMax).forEach((p) => out.push({ k: "", o: 11, h: `<span class="quien">Potrero ${esc(p.nombre)}</span><span>El ganado lleva ${p.dias} días ahí (lo recomendado para este potrero es ${p.ocupaMax}). ${est.some((x) => x.estado === "listo") ? `Ya está listo: ${est.filter((x) => x.estado === "listo").map((x) => esc(x.nombre)).join(", ")}.` : ""}</span>` }));
  if (!est.some((p) => p.estado === "ocupado" && p.dias > p.ocupaMax)) est.filter((p) => p.estado === "listo" && p.dias - p.descanso <= 7).forEach((p) => out.push({ k: "info", o: 12, h: `<span class="quien">Potrero ${esc(p.nombre)} listo</span><span>Lleva ${p.dias} días de descanso. Es buen momento para entrar con el ganado.</span>` }));
  return out;
}
function centroFinca() {
  const f = cfg(); if (f.lat && f.lng) return [f.lat, f.lng];
  const pts = S.potreros.flatMap((p) => p.coords || []); if (pts.length) return [avg(pts.map((x) => x[0])), avg(pts.map((x) => x[1]))];
  return [4.4277, -74.1513];
}

function vPotreros() {
  const el = $("#v-potreros"), est = estadoPotreros();
  const orden = { ocupado: 0, listo: 1, descanso: 2, sinuso: 3 };
  est.sort((a, b) => orden[a.estado] - orden[b.estado] || (a.listoEn ?? 0) - (b.listoEn ?? 0) || a.nombre.localeCompare(b.nombre, "es", { numeric: true }));
  const total = est.reduce((s, p) => s + (p.area || 0), 0), conMapa = est.some((p) => p.coords && p.coords.length > 2);
  el.innerHTML = `
    <div class="row spread"><h2>Potreros${est.length ? " · " + est.length : ""}</h2><div class="row"><button class="btn ghost sm" id="poMover" type="button" ${est.length ? "" : "disabled"}>Mover ganado</button><button class="btn sm" id="poNuevo" type="button">+ Potrero</button></div></div>
    ${est.length ? `<div class="kpis">
      <div class="kpi"><span class="eyebrow">Área</span><b>${total ? nf(total, 1) + " ha" : "–"}</b><span class="small muted">${est.filter((p) => !p.area).length ? est.filter((p) => !p.area).length + " sin área" : "&nbsp;"}</span></div>
      <div class="kpi"><span class="eyebrow">Listos para entrar</span><b>${est.filter((p) => p.estado === "listo").length}</b><span class="small muted">${est.filter((p) => p.estado === "descanso").length} descansando</span></div>
    </div>` : ""}
    ${conMapa ? `<div class="panel" style="padding:0;overflow:hidden"><div id="poMapa" style="height:280px;background:var(--sunk)"></div></div>` : ""}
    <div class="lista">${est.length ? est.map((p) => `<button class="card" type="button" data-p="${esc(p.id)}">
      <div class="row spread"><h3>${esc(p.nombre)}</h3><span class="chip ${ESTADO_POT[p.estado][1]}">${ESTADO_POT[p.estado][0]}</span></div>
      <div class="facts small muted">
        <div>Área<b>${p.area ? nf(p.area, 2) + " ha" : "–"}</b></div>
        ${p.estado === "ocupado" ? `<div>Días con ganado<b>${p.dias}</b></div><div>Animales<b>${p.animales.length}${p.carga ? ` · ${nf(p.carga, 1)}/ha` : ""}</b></div>`
        : p.estado === "descanso" ? `<div>Descanso<b>${p.dias} de ${p.descanso} días</b></div><div>Listo<b>${fmt(p.listoFecha)}</b></div>`
        : p.estado === "listo" ? `<div>Descanso<b>${p.dias} días</b></div><div>Pasto<b>${esc(p.pasto || "–")}</b></div>`
        : `<div>Pasto<b>${esc(p.pasto || "–")}</b></div><div>Descanso meta<b>${p.descanso} días</b></div>`}
      </div>
      ${p.estado === "descanso" ? `<div class="qbar"><i style="width:${Math.min(100, (p.dias / p.descanso) * 100)}%;background:var(--amber)"></i></div>` : ""}
    </button>`).join("") : `<div class="empty">Registre sus potreros para llevar la rotación: dónde está el ganado, cuántos días lleva descansando cada uno y cuándo está listo.<button class="btn" type="button" id="poNuevo2">Agregar el primer potrero</button></div>`}</div>
    ${est.length ? `<p class="small muted">Días de descanso meta: en kikuyo de la Sabana se usan entre 35 y 45 días según la época de lluvias; ajústelos en cada potrero.</p>` : ""}`;
  $("#poNuevo").onclick = () => formPotrero();
  const n2 = $("#poNuevo2"); if (n2) n2.onclick = () => formPotrero();
  $("#poMover").onclick = () => moverGanado();
  $$("[data-p]", el).forEach((b) => (b.onclick = () => detallePotrero(b.dataset.p)));
  if (conMapa) cargarLeaflet().then((L) => {
    const div = $("#poMapa"); if (!div || div._mapa) return;
    const map = L.map(div, { zoomControl: true, attributionControl: true }); div._mapa = map;
    capaSatelite(L).addTo(map);
    const grupo = L.featureGroup().addTo(map);
    est.filter((p) => p.coords && p.coords.length > 2).forEach((p) => {
      L.polygon(p.coords, { color: "#fff", weight: 2, fillColor: COLOR_POT[p.estado], fillOpacity: 0.45 }).addTo(grupo)
        .bindTooltip(`${p.nombre} · ${ESTADO_POT[p.estado][0]}`, { permanent: true, direction: "center", className: "poEtq" }).on("click", () => detallePotrero(p.id));
    });
    map.fitBounds(grupo.getBounds(), { padding: [20, 20], maxZoom: 18 });
  }).catch(() => { const d = $("#poMapa"); if (d) d.innerHTML = `<p class="small muted" style="padding:16px">El mapa necesita señal para cargar.</p>`; });
}

function detallePotrero(id) {
  const p = estadoPotreros().find((x) => x.id === id); if (!p) return;
  const hist = S.ocupaciones.filter((o) => o.potreroId === id).sort((a, b) => (a.entrada < b.entrada ? 1 : -1)).slice(0, 12);
  const gastos = S.gastos.filter((g) => g.potreroId === id).sort((a, b) => (a.fecha < b.fecha ? 1 : -1)).slice(0, 8);
  sheet(cab(esc(p.nombre)) + `
    <div><span class="chip ${ESTADO_POT[p.estado][1]}">${ESTADO_POT[p.estado][0]}</span></div>
    <div class="facts small muted"><div>Área<b>${p.area ? nf(p.area, 2) + " ha" : "–"}</b></div><div>Pasto<b>${esc(p.pasto || "–")}</b></div><div>Descanso meta<b>${p.descanso} días</b></div>
      ${p.estado === "ocupado" ? `<div>Con ganado desde<b>${fmt(p.entrada)}</b></div><div>Animales<b>${p.animales.length}</b></div><div>Carga<b>${p.carga ? nf(p.carga, 1) + "/ha" : "–"}</b></div>` : ""}
      ${p.estado === "descanso" || p.estado === "listo" ? `<div>Salió el ganado<b>${fmt(p.salida)}</b></div><div>Días de descanso<b>${p.dias}</b></div><div>Listo<b>${p.estado === "listo" ? "ya" : fmt(p.listoFecha)}</b></div>` : ""}
    </div>
    ${p.estado === "ocupado" && p.grupos.length ? `<p class="small">Grupo: ${esc(p.grupos.join(", "))}<br><span class="muted">${p.animales.map(esc).join(", ")}</span></p>` : ""}
    <div class="acciones">
      <button class="accion" type="button" data-x="mover"><b>Mover ganado aquí</b></button>
      ${p.estado === "ocupado" ? `<button class="accion" type="button" data-x="sacar"><b>Sacar el ganado</b></button>` : ""}
      ${puedeVerPlata() ? `<button class="accion" type="button" data-x="abono"><b>Registrar abono o arreglo</b></button>` : ""}
      <button class="accion" type="button" data-x="mapa"><b>${p.coords && p.coords.length > 2 ? "Redibujar en el mapa" : "Dibujar en el mapa"}</b></button>
    </div>
    ${hist.length ? `<div><span class="eyebrow">Rotación</span><div class="tablewrap"><table><tr><th>Entró</th><th>Salió</th><th class="r">Días</th><th>Grupo</th></tr>${hist.map((o) => `<tr><td>${fmt(o.entrada)}</td><td>${o.salida ? fmt(o.salida) : "—"}</td><td class="r">${diff(o.salida || hoy(), o.entrada)}</td><td>${esc(o.grupo || "")} (${(o.animales || []).length})</td></tr>`).join("")}</table></div></div>` : ""}
    ${gastos.length ? `<div><span class="eyebrow">Gastos del potrero</span><div class="tablewrap"><table>${gastos.map((g) => `<tr><td>${fmt(g.fecha)}</td><td>${esc(g.descripcion || g.categoria)}</td><td class="r">${pesos(g.valor)}</td></tr>`).join("")}</table></div></div>` : ""}
    <div class="row"><button class="btn ghost sm" type="button" data-x="editar">Editar</button><button class="btn ghost sm" type="button" data-x="borrar">Eliminar</button></div>`, (s) => {
    $$("[data-x]", s).forEach((b) => (b.onclick = function () {
      const x = b.dataset.x, pot = S.potreros.find((y) => y.id === id);
      if (x === "mover") moverGanado(id);
      else if (x === "sacar") guardarYcerrar(async () => { for (const o of S.ocupaciones.filter((o) => o.potreroId === id && !o.salida)) await save("ocupaciones", { ...o, salida: hoy() }); }, "Ganado fuera del potrero");
      else if (x === "abono") formGasto(null, { categoria: "Fertilizantes y potreros", potreroId: id, descripcion: "Abono " + pot.nombre });
      else if (x === "mapa") dibujarPotrero(pot);
      else if (x === "editar") formPotrero(pot);
      else if (x === "borrar") confirmar(this, "Toque otra vez para eliminar", () => guardarYcerrar(async () => { for (const o of S.ocupaciones.filter((o) => o.potreroId === id)) await del("ocupaciones", o.id); await del("potreros", id); }, "Potrero eliminado"));
    }));
  });
}

function formPotrero(p, coordsNuevas) {
  const x = { descanso: DESCANSO_DEF, ocupaMax: OCUPA_DEF, pasto: "Kikuyo", ...(p || {}) };
  if (coordsNuevas) { x.coords = coordsNuevas; x.area = Math.round(areaHa(coordsNuevas) * 100) / 100; }
  sheet(cab(p && p.id ? "Editar potrero" : "Nuevo potrero") + `
    <form id="fPo" class="grid2">
      <label class="f full">Nombre<input id="poN" value="${esc(x.nombre || "")}" placeholder="Ej. El bajo, Potrero 3" required autocomplete="off"></label>
      <label class="f">Pasto<select id="poP">${PASTOS.map((t) => `<option${t === x.pasto ? " selected" : ""}>${t}</option>`).join("")}</select></label>
      <label class="f">Área (hectáreas)<input id="poA" inputmode="decimal" value="${x.area != null ? nf(x.area, 2) : ""}" placeholder="Ej. 1,5"></label>
      <label class="f">Días de descanso meta<input id="poD" inputmode="numeric" value="${x.descanso}"></label>
      <label class="f">Días máximos con ganado<input id="poO" inputmode="numeric" value="${x.ocupaMax}"></label>
      ${x.coords && x.coords.length > 2 ? `<p class="small muted full">Dibujado en el mapa: ${x.coords.length} puntos · ${nf(areaHa(x.coords), 2)} ha.</p>` : `<p class="small muted full">Si no sabe el área, guárdelo y luego dibújelo en el mapa: la app la calcula.</p>`}
      <button class="btn full" type="submit">Guardar potrero</button>
      <button class="btn ghost full" type="button" id="poMapaB">${x.coords && x.coords.length > 2 ? "Redibujar en el mapa" : "Dibujar en el mapa"}</button>
    </form>`, (s) => {
    const datos = () => ({ ...x, id: x.id || uid(), nombre: $("#poN", s).value.trim(), pasto: $("#poP", s).value, area: pn($("#poA", s).value), descanso: pint($("#poD", s).value) || DESCANSO_DEF, ocupaMax: pint($("#poO", s).value) || OCUPA_DEF });
    $("#fPo", s).onsubmit = (ev) => { ev.preventDefault(); const d = datos(); if (!d.nombre) return toast("Póngale un nombre al potrero"); guardarYcerrar(() => save("potreros", d), "Potrero guardado"); };
    $("#poMapaB", s).onclick = () => { const d = datos(); if (!d.nombre) d.nombre = "Potrero nuevo"; dibujarPotrero(d); };
  });
}

let vigilaGPS = null;
function dibujarPotrero(p) {
  const pts = [];
  sheet(cab("Dibujar " + esc(p.nombre)) + `
    <div class="opciones"><button type="button" class="chipbtn" data-m="tocar" aria-pressed="true">Tocar el mapa</button><button type="button" class="chipbtn" data-m="caminar" aria-pressed="false">Caminar el borde con el GPS</button></div>
    <p class="small muted" id="dAyuda">Toque cada esquina del potrero en el mapa, en orden.</p>
    <div id="dMapa" style="height:55vh;border-radius:12px;overflow:hidden;background:var(--sunk)"></div>
    <div class="row spread"><span class="small"><b id="dPts">0</b> puntos · <b id="dArea">–</b></span><span class="row"><button class="btn ghost sm" type="button" id="dUndo">Deshacer</button><button class="btn sm" type="button" id="dOk">Terminar</button></span></div>`, (s) => {
    let modo = "tocar", map, poly, marcas;
    const pintar = () => { $("#dPts", s).textContent = pts.length; const a = areaHa(pts); $("#dArea", s).textContent = a ? nf(a, 2) + " ha" : "–"; if (poly) poly.setLatLngs(pts); if (marcas) { marcas.clearLayers(); pts.forEach((q) => window.L.circleMarker(q, { radius: 5, color: "#fff", weight: 2, fillColor: "#1f6b45", fillOpacity: 1 }).addTo(marcas)); } };
    const pararGPS = () => { if (vigilaGPS != null) { navigator.geolocation.clearWatch(vigilaGPS); vigilaGPS = null; } };
    cargarLeaflet().then((L) => {
      const div = $("#dMapa", s); if (!div) return;
      map = L.map(div); capaSatelite(L).addTo(map);
      const ex = p.coords && p.coords.length > 2 ? p.coords : null;
      if (ex) map.fitBounds(L.latLngBounds(ex), { padding: [30, 30] }); else map.setView(centroFinca(), 16);
      S.potreros.filter((o) => o.id !== p.id && o.coords && o.coords.length > 2).forEach((o) => L.polygon(o.coords, { color: "#fff", weight: 1, fillOpacity: 0.15 }).addTo(map).bindTooltip(o.nombre));
      poly = L.polygon([], { color: "#fff", weight: 2, fillColor: "#1f6b45", fillOpacity: 0.35 }).addTo(map); marcas = L.layerGroup().addTo(map);
      map.on("click", (e) => { if (modo === "tocar") { pts.push([e.latlng.lat, e.latlng.lng]); pintar(); } });
      if (!ex && navigator.geolocation) navigator.geolocation.getCurrentPosition((pos) => map.setView([pos.coords.latitude, pos.coords.longitude], 17), () => {}, { enableHighAccuracy: true, timeout: 8000 });
    }).catch(() => { $("#dMapa", s).innerHTML = `<p class="small muted" style="padding:16px">El mapa necesita señal. Puede escribir el área a mano en el potrero.</p>`; });
    $$("[data-m]", s).forEach((b) => (b.onclick = () => {
      modo = b.dataset.m; $$("[data-m]", s).forEach((y) => y.setAttribute("aria-pressed", y === b)); pararGPS();
      if (modo === "caminar") {
        if (!navigator.geolocation) return toast("Este celular no deja usar el GPS desde la app");
        $("#dAyuda", s).textContent = "Camine por el borde del potrero con el celular en la mano. Se marca un punto cada pocos metros. Toque Terminar al volver al inicio.";
        vigilaGPS = navigator.geolocation.watchPosition((pos) => {
          const q = [pos.coords.latitude, pos.coords.longitude]; if (pos.coords.accuracy > 25) return;
          if (!pts.length || distM(pts[pts.length - 1], q) >= 4) { pts.push(q); pintar(); if (map) map.panTo(q); }
        }, () => toast("Active la ubicación del celular para caminar el borde"), { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
      } else $("#dAyuda", s).textContent = "Toque cada esquina del potrero en el mapa, en orden.";
    }));
    $("#dUndo", s).onclick = () => { pts.pop(); pintar(); };
    $("#dOk", s).onclick = () => { pararGPS(); if (pts.length < 3) return toast("Marque al menos 3 puntos"); formPotrero(p, pts.map((q) => [Math.round(q[0] * 1e7) / 1e7, Math.round(q[1] * 1e7) / 1e7])); };
    const obs = new MutationObserver(() => { if (!document.body.contains(s)) { pararGPS(); obs.disconnect(); } }); obs.observe($("#sheetHost"), { childList: true });
  });
}

function moverGanado(destino) {
  const vivos = activos(); if (!vivos.length) return faltanAnimales();
  if (!S.potreros.length) return formPotrero();
  const est = estadoPotreros();
  const GRUPOS = { lactancia: "En ordeño", seca: "Secas", novilla: "Novillas", ternera: "Terneras/os" };
  const selA = selectorAnimales(vivos, { multi: true, atajos: true });
  sheet(cab("Mover ganado") + `
    <form id="fMv" class="stack">
      <label class="f">¿A cuál potrero?<select id="mvP">${est.map((p) => `<option value="${esc(p.id)}"${p.id === destino ? " selected" : ""}>${esc(p.nombre)} · ${p.estado === "listo" ? "listo" : p.estado === "descanso" ? `descansando ${p.dias}/${p.descanso} días` : p.estado === "ocupado" ? "con ganado" : "sin registro"}</option>`).join("")}</select></label>
      <div><span class="small muted" style="font-weight:700">¿Qué grupo?</span><div class="opciones" style="margin-top:6px">${Object.entries(GRUPOS).filter(([k]) => vivos.some((a) => a.estado === k)).map(([k, v]) => `<button type="button" class="chipbtn" data-g="${k}" aria-pressed="false">${v} (${vivos.filter((a) => a.estado === k).length})</button>`).join("")}<button type="button" class="chipbtn" data-g="elegir" aria-pressed="false">Elegir animales</button></div></div>
      <div id="mvSel" hidden>${selA.html}</div>
      <label class="f">Fecha<input type="date" id="mvF" value="${hoy()}" max="${hoy()}"></label>
      <p class="small muted" id="mvInfo"></p>
      <button class="btn" type="submit">Mover</button>
    </form>`, (s) => {
    selA.init(s); let grupo = null;
    const info = () => { const p = est.find((x) => x.id === $("#mvP", s).value); $("#mvInfo", s).textContent = p && p.estado === "descanso" ? `Ojo: ${p.nombre} lleva ${p.dias} de ${p.descanso} días de descanso. Entrar antes debilita el pasto.` : ""; };
    $("#mvP", s).onchange = info; info();
    $$("[data-g]", s).forEach((b) => (b.onclick = () => { grupo = b.dataset.g; $$("[data-g]", s).forEach((y) => y.setAttribute("aria-pressed", y === b)); $("#mvSel", s).hidden = grupo !== "elegir"; }));
    $("#fMv", s).onsubmit = (ev) => { ev.preventDefault();
      if (!grupo) return toast("Elija qué grupo va a mover");
      const aretes = grupo === "elegir" ? selA.get() : vivos.filter((a) => a.estado === grupo).map((a) => a.arete);
      if (!aretes.length) return toast("No hay animales en ese grupo");
      const destinoId = $("#mvP", s).value, fecha = $("#mvF", s).value, nombreG = grupo === "elegir" ? "Varios" : GRUPOS[grupo];
      guardarYcerrar(async () => {
        for (const o of ocupAbiertas().filter((o) => (o.animales || []).some((a) => aretes.includes(a)))) {
          const resto = o.animales.filter((a) => !aretes.includes(a));
          await save("ocupaciones", { ...o, salida: fecha });
          if (resto.length) await save("ocupaciones", { id: uid(), potreroId: o.potreroId, grupo: o.grupo, animales: resto, entrada: fecha, salida: null });
        }
        await save("ocupaciones", { id: uid(), potreroId: destinoId, grupo: nombreG, animales: aretes, entrada: fecha, salida: null });
      }, `${aretes.length} animales movidos a ${S.potreros.find((p) => p.id === destinoId).nombre}`);
    };
  });
}

/* ---------- salud: revisión de síntomas y enfermedades de la zona ---------- */
const HS = () => window.HC_SALUD;
function vSalud(el) {
  const H = HS(); if (!H) { el.innerHTML = `<div class="empty">No se pudo cargar la información de salud.</div>`; return; }
  const revisiones = S.eventos.filter((e) => e.tipo === "salud").sort((a, b) => (a.fecha < b.fecha ? 1 : -1)).slice(0, 8);
  el.innerHTML = `
    <div class="panel stack">
      <h3>¿Tiene un animal enfermo?</h3>
      <p class="small muted">Marque lo que ve y la app le muestra las causas más probables, qué hacer ya y qué tan rápido llamar al veterinario.</p>
      <button class="btn" type="button" id="saRev">Revisar síntomas</button>
    </div>
    ${revisiones.length ? `<div class="panel stack"><h3>Revisiones recientes</h3>${revisiones.map((e) => `<div class="small"><b>${fmt(e.fecha)}</b> · <span class="tag">${esc(e.arete)}</span> ${esc((e.posibles || []).slice(0, 2).join(", ") || "sin coincidencias")}</div>`).join("")}</div>` : ""}
    <div class="stack"><h3>Enfermedades comunes en la zona</h3>
      <div class="lista">${H.ENF.map((e) => `<button class="card" type="button" data-en="${e.id}"><div class="row spread"><b>${esc(e.n)}</b><span class="chip ${e.urg === "urgente" ? "retiro" : e.urg === "pronto" ? "seca" : ""}">${e.urg === "urgente" ? "Urgente" : e.urg === "pronto" ? "Pronto" : "Vigilar"}</span></div><span class="small muted">${esc(e.tipo)}${e.zoo ? " · pasa a personas" : ""}</span></button>`).join("")}</div>
    </div>
    <p class="small muted">${esc(H.fuente)}</p>`;
  $("#saRev").onclick = () => formSintomas();
  $$("[data-en]", el).forEach((b) => (b.onclick = () => fichaEnfermedad(b.dataset.en)));
}
function fichaEnfermedad(id, extra = "") {
  const H = HS(), e = H.ENF.find((x) => x.id === id); if (!e) return;
  const u = H.URGENCIA[e.urg];
  sheet(cab(esc(e.n)) + `
    ${extra}
    <div class="alerta ${u[1]}"><span class="quien">${u[0]}</span><span>${esc(e.tipo)}${e.ica ? " · Enfermedad que se reporta al ICA" : ""}${e.zoo ? " · Puede pasar a las personas" : ""}</span></div>
    <p>${esc(e.r)}</p>
    <p class="small muted">${esc(e.zona)}</p>
    <div><span class="eyebrow">Señales</span><p class="small">${Object.keys(e.s).map((k) => esc((H.SINTOMAS.find((s) => s.id === k) || {}).t || k)).join(" · ")}</p></div>
    <div><span class="eyebrow">Qué hacer ahora</span><ul class="small" style="margin:6px 0 0;padding-left:20px">${e.hacer.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
    <div><span class="eyebrow">Cómo prevenirla</span><ul class="small" style="margin:6px 0 0;padding-left:20px">${e.prev.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
    <p class="small muted">Orientación general: el diagnóstico y el tratamiento los define el médico veterinario. Respete siempre los días de retiro de la leche.</p>`);
}
function formSintomas(arete) {
  const H = HS(); if (!H) return toast("No se pudo cargar la información de salud");
  const vivos = activos();
  const selA = vivos.length ? selectorAnimales(vivos, { sel: arete ? [arete] : [] }) : null;
  const grupos = [...new Set(H.SINTOMAS.map((s) => s.g))];
  sheet(cab("Revisar síntomas") + `
    <div class="alerta info"><span class="quien">Solo es una orientación</span><span>No reemplaza al veterinario. Ante un animal caído, con convulsiones o con ampollas, llame de una vez.</span></div>
    ${selA ? `<div><span class="small muted" style="font-weight:700">¿Cuál animal? (opcional, ayuda a acertar)</span>${selA.html}</div>` : ""}
    ${grupos.map((g) => `<div><span class="eyebrow">${esc(g)}</span><div class="opciones" style="margin-top:6px">${H.SINTOMAS.filter((s) => s.g === g).map((s) => `<button type="button" class="chipbtn" data-si="${s.id}" aria-pressed="false">${esc(s.t)}</button>`).join("")}</div></div>`).join("")}
    <div><span class="eyebrow">Lo que pasa en la finca</span><div class="opciones" style="margin-top:6px">${H.CONTEXTO.map((c) => `<button type="button" class="chipbtn" data-cx="${c.id}" aria-pressed="false">${esc(c.t)}</button>`).join("")}</div></div>
    <button class="btn" type="button" id="siVer">Ver posibles causas</button>`, (s) => {
    if (selA) selA.init(s);
    const marcados = new Set(), ctx = new Set();
    $$("[data-si]", s).forEach((b) => (b.onclick = () => { marcados.has(b.dataset.si) ? marcados.delete(b.dataset.si) : marcados.add(b.dataset.si); b.setAttribute("aria-pressed", marcados.has(b.dataset.si)); }));
    $$("[data-cx]", s).forEach((b) => (b.onclick = () => { ctx.has(b.dataset.cx) ? ctx.delete(b.dataset.cx) : ctx.add(b.dataset.cx); b.setAttribute("aria-pressed", ctx.has(b.dataset.cx)); }));
    $("#siVer", s).onclick = () => {
      if (!marcados.size) return toast("Marque al menos un síntoma");
      const ar = selA ? selA.get()[0] : null, an = ar ? S.animales.find((x) => x.arete === ar) : null;
      const c = an ? ciclo(an) : null;
      const ternero = an ? (an.estado === "ternera" || (an.nacimiento && diff(hoy(), an.nacimiento) < 180)) : null;
      const diasPosparto = c && c.ultParto ? diff(hoy(), c.ultParto) : null;
      resultadoSintomas({ arete: ar, sintomas: [...marcados], contexto: [...ctx], diasPosparto, ternero });
    };
  });
}
function resultadoSintomas(q) {
  const H = HS(), r = H.diagnosticar(q);
  const nombreS = (id) => (H.SINTOMAS.find((s) => s.id === id) || {}).t || id;
  sheet(cab("Posibles causas") + `
    ${q.arete ? `<p class="small muted">Animal <span class="tag">${esc(q.arete)}</span>${q.diasPosparto != null ? ` · ${q.diasPosparto} días en leche` : ""}${q.ternero ? " · ternero" : ""}</p>` : ""}
    ${r.alarmas.map((a) => `<div class="alerta bad"><span class="quien">Atención</span><span>${esc(a)}</span></div>`).join("")}
    ${r.posibles.length ? r.posibles.map((p, i) => { const u = H.URGENCIA[p.e.urg]; return `<button class="card" type="button" data-en="${p.e.id}">
        <div class="row spread"><b>${i + 1}. ${esc(p.e.n)}</b><span class="chip ${p.pct >= 70 ? "pren" : p.pct >= 40 ? "seca" : ""}">${p.pct >= 70 ? "Coincide mucho" : p.pct >= 40 ? "Coincide en parte" : "Posible"}</span></div>
        <span class="small">${esc(p.e.r)}</span>
        <span class="small muted">Coincide en: ${p.coincide.map((x) => esc(nombreS(x).toLowerCase())).join(", ")}</span>
        <span class="small" style="color:var(${p.e.urg === "urgente" ? "--bad" : "--fg"});font-weight:700">${u[0]}${p.e.ica ? " · avisar al ICA" : ""}</span>
      </button>`; }).join("")
      : `<div class="empty">Con esos síntomas no encontramos una causa clara en la base. Consulte al veterinario y describa lo que ve.</div>`}
    <p class="small muted">Toque cada una para ver qué hacer ahora y cómo prevenirla. ${esc(H.fuente)}</p>
    <div class="row"><button class="btn" type="button" id="reG">${q.arete ? "Guardar en el historial" : "Listo"}</button><button class="btn ghost" type="button" id="reV">Cambiar síntomas</button></div>`, (s) => {
    $$("[data-en]", s).forEach((b) => (b.onclick = () => fichaEnfermedad(b.dataset.en, `<button class="btn ghost sm" type="button" id="feVolver">← Volver a los resultados</button>`) || (setTimeout(() => { const v = $("#feVolver"); if (v) v.onclick = () => resultadoSintomas(q); }, 0))));
    $("#reV", s).onclick = () => formSintomas(q.arete);
    $("#reG", s).onclick = () => { if (!q.arete) return cerrar();
      guardarYcerrar(() => save("eventos", { id: uid(), arete: q.arete, tipo: "salud", fecha: hoy(), sintomas: q.sintomas.map(nombreS), posibles: r.posibles.map((p) => p.e.n), nota: "Revisión de síntomas: " + q.sintomas.map(nombreS).join(", ") }), "Guardado en el historial"); };
  });
}

/* ---------- nube: cuenta, varias personas y sincronización (Supabase) ---------- */
let NUBE_CONF = null, cliente = null, sesion = null, sincronizando = false, timerSync = null;
const ROLES = { dueno: "Dueño", ordenador: "Ordeñador", veterinario: "Veterinario" };
const nubeCfg = () => ({ fincaId: null, fincaNombre: "", rol: null, ultimoPull: null, ultimaSync: null, error: null, ...(S.config.find((c) => c.id === "nube") || {}), id: "nube" });
const nubeActiva = () => !!(NUBE_CONF && nubeCfg().fincaId);
const puedeVerPlata = () => !nubeActiva() || nubeCfg().rol === "dueno" || !nubeCfg().rol;
async function guardarNube(cambios) { await save("config", { ...nubeCfg(), ...cambios }, { remoto: true }); }
async function cargarConfNube() {
  if (window.__HC_REMOTO) { NUBE_CONF = { prueba: true }; return; }
  try { const r = await fetch("nube.json", { cache: "no-cache" }); if (r.ok) { const d = await r.json(); if (d && d.url && d.anonKey) { NUBE_CONF = d; try { localStorage.setItem("hc-nube-conf", JSON.stringify(d)); } catch (e) {} } } } catch (e) {}
  if (!NUBE_CONF) { try { const d = JSON.parse(localStorage.getItem("hc-nube-conf") || "null"); if (d && d.url && d.anonKey) NUBE_CONF = d; } catch (e) {} }
}
function cargarSupabase() {
  if (window.supabase && window.supabase.createClient) return Promise.resolve(window.supabase);
  return new Promise((res, rej) => { const sc = document.createElement("script"); sc.src = "vendor/supabase.js"; sc.onload = () => res(window.supabase); sc.onerror = () => rej(new Error("sin conexión")); document.head.appendChild(sc); });
}
/* Adaptador: todo lo que la app le pide al servidor pasa por aquí */
async function remoto() {
  if (window.__HC_REMOTO) return window.__HC_REMOTO;
  if (!NUBE_CONF) throw new Error("La nube no está configurada");
  if (!cliente) { const sb = await cargarSupabase(); cliente = sb.createClient(NUBE_CONF.url, NUBE_CONF.anonKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: "hato-claro-sesion" } }); }
  const c = cliente, ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
  return {
    async sesion() { const { data } = await c.auth.getSession(); return data.session ? { email: data.session.user.email, userId: data.session.user.id } : null; },
    async enviarCodigo(email) { ok(await c.auth.signInWithOtp({ email, options: { shouldCreateUser: true } })); },
    async verificarCodigo(email, token) { const d = ok(await c.auth.verifyOtp({ email, token, type: "email" })); return { email: d.user.email, userId: d.user.id }; },
    async salir() { await c.auth.signOut(); },
    async misFincas() { const { data } = await c.auth.getUser(); const yo = data && data.user ? data.user.id : null; if (!yo) return []; return (ok(await c.from("miembros").select("rol, fincas(id, nombre)").eq("user_id", yo)) || []).filter((m) => m.fincas).map((m) => ({ id: m.fincas.id, nombre: m.fincas.nombre, rol: m.rol })); },
    async crearFinca(nombre) { return ok(await c.rpc("crear_finca", { n: nombre })); },
    async unirse(codigo) { return ok(await c.rpc("unirse_finca", { c: codigo })); },
    async invitar(fincaId, rol) { return ok(await c.rpc("crear_invitacion", { f: fincaId, r: rol })); },
    async miembros(fincaId) { return ok(await c.rpc("miembros_de", { f: fincaId })) || []; },
    async renombrar(fincaId, nombre) { ok(await c.from("fincas").update({ nombre }).eq("id", fincaId)); },
    async quitar(fincaId, userId) { ok(await c.rpc("quitar_miembro", { f: fincaId, u: userId })); },
    async subir(filas) { ok(await c.from("registros").upsert(filas, { onConflict: "finca_id,coleccion,id" })); },
    async bajar(fincaId, desde) { let q = c.from("registros").select("coleccion,id,datos,borrado,actualizado").eq("finca_id", fincaId).order("actualizado", { ascending: true }).limit(1000); if (desde) q = q.gt("actualizado", desde); return ok(await q) || []; },
  };
}
async function iniciarNube() {
  await cargarConfNube(); if (!NUBE_CONF) return;
  try { const r = await remoto(); sesion = await r.sesion(); } catch (e) { sesion = null; }
  if (nubeActiva()) {
    sincronizar(); setInterval(() => sincronizar(), 3 * 60 * 1000); window.addEventListener("online", () => sincronizar());
    window.addEventListener("offline", async () => { try { colaPend = (await leerCola()).length; } catch (x) {} if (vista === "mas") render(); });
    // al volver a la app (celular que estaba en segundo plano) trae lo nuevo de una vez
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") sincronizar(); });
  }
}
function programarSync() { clearTimeout(timerSync); timerSync = setTimeout(() => sincronizar(), 4000); leerCola().then((c) => (colaPend = c.length)).catch(() => {}); }
let colaPend = 0;
async function leerCola() { return memOnly ? [] : (await tx("cola", "readonly", (st) => st.getAll())) || []; }
async function sincronizar({ silencioso = true } = {}) {
  if (!nubeActiva() || sincronizando) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  sincronizando = true; let cambios = 0;
  try {
    const r = await remoto(), n = nubeCfg(), finca = n.fincaId;
    if (!sesion) { try { sesion = await r.sesion(); } catch (e) {} if (!sesion) throw new Error("Entre otra vez con su correo en Más"); if (!n.email) await guardarNube({ email: sesion.email }); }
    // 1. subir lo pendiente
    const cola = await leerCola();
    const lotes = []; let act = [], peso = 0;
    for (const q of cola) { const d = S[q.col] && S[q.col].find((x) => x.id === q.docId), t = d ? JSON.stringify(d).length : 50; if (act.length && (act.length >= 200 || peso + t > 1500000)) { lotes.push(act); act = []; peso = 0; } act.push(q); peso += t; }
    if (act.length) lotes.push(act);
    for (const lote of lotes) {
      const filas = lote.map((q) => { const doc = S[q.col] && S[q.col].find((x) => x.id === q.docId); return { finca_id: finca, coleccion: q.col, id: q.docId, datos: doc && !q.borrado ? doc : {}, borrado: q.borrado || !doc }; });
      await r.subir(filas);
      await tx("cola", "readwrite", (st) => lote.forEach((q) => st.delete(q.id)));
    }
    // 2. bajar lo nuevo (con 2 minutos de traslape para no perder cambios simultáneos)
    const pendientes = new Set((await leerCola()).map((q) => q.id));
    let desde = n.ultimoPull ? new Date(new Date(n.ultimoPull).getTime() - 120000).toISOString() : null, ultimo = n.ultimoPull;
    for (let vuelta = 0; vuelta < 50; vuelta++) {
      const filas = await r.bajar(finca, desde);
      if (nubeCfg().fincaId !== finca) throw new Error("Cambió de finca durante la sincronización");
      for (const f of filas) {
        if (!COLS.includes(f.coleccion) || !sincroniza(f.coleccion, f.id) || pendientes.has(f.coleccion + "|" + f.id)) continue;
        const local = S[f.coleccion].find((x) => x.id === f.id);
        if (f.borrado) { if (local) { await del(f.coleccion, f.id, { remoto: true }); cambios++; } }
        else if (!local || JSON.stringify(local) !== JSON.stringify({ ...f.datos, id: f.id })) { await save(f.coleccion, { ...f.datos, id: f.id }, { remoto: true }); cambios++; }
      }
      if (filas.length) { ultimo = filas[filas.length - 1].actualizado; desde = ultimo; }
      if (filas.length < 1000) break;
    }
    if (nubeCfg().fincaId !== finca) throw new Error("Cambió de finca durante la sincronización");
    await guardarNube({ ultimoPull: ultimo, ultimaSync: new Date().toISOString(), error: null });
    colaPend = (await leerCola()).length;
  } catch (e) {
    if (!/Cambió de finca/.test(e.message || "")) await guardarNube({ error: String(e.message || e) });
    try { colaPend = (await leerCola()).length; } catch (x) {}
    if (!silencioso) toast("No se pudo sincronizar: " + (e.message || e));
  } finally { sincronizando = false; }
  if (cambios || vista === "mas") render();
  return cambios;
}
async function encolarTodo() {
  if (memOnly) return;
  await tx("cola", "readwrite", (st) => COLS.forEach((c) => S[c].forEach((d) => sincroniza(c, d.id) && st.put({ id: c + "|" + d.id, col: c, docId: d.id, borrado: false }))));
}
async function conectarFinca(f, modo) {
  // modo: "subir" (esta finca local va a la nube), "bajar" (reemplazar lo local con lo de la nube)
  for (let i = 0; sincronizando && i < 150; i++) await new Promise((r) => setTimeout(r, 200)); // que termine la sincronización en curso
  if (modo === "bajar") await vaciarTodo(CONFIG_LOCAL);
  await guardarNube({ fincaId: f.id, fincaNombre: f.nombre, rol: f.rol, email: sesion && sesion.email, ultimoPull: null, error: null });
  try { localStorage.setItem("hc-visto-" + f.id, new Date().toISOString()); } catch (e) {}
  if (modo === "subir") await encolarTodo();
  await sincronizar({ silencioso: false });
}

function panelNube() {
  if (!NUBE_CONF) return `<div class="panel stack"><h2>Varios celulares y personas</h2>
      <p class="muted">Para que el ordeñador registre en la finca y usted vea todo desde otro celular, hace falta activar el servidor de Hato Claro. Todavía no está configurado.</p></div>`;
  const n = nubeCfg();
  if (!sesion && n.fincaId) return `<div class="panel stack"><h2>Finca en la nube</h2>
      <div class="facts small muted"><div>Finca<b>${esc(n.fincaNombre)}</b></div><div>Su rol<b>${esc(ROLES[n.rol] || n.rol || "–")}</b></div></div>
      <p class="small muted">Sin conexión con la nube en este momento. Puede seguir registrando: todo se envía cuando vuelva la señal.</p>
      <button class="btn ghost" type="button" id="nuEntrar">Entrar otra vez con mi correo</button>
      <button class="btn ghost" type="button" id="nuSalir">Salir de la cuenta</button></div>`;
  if (!sesion) return `<div class="panel stack"><h2>Varios celulares y personas</h2>
      <p class="muted">Entre con su correo para guardar la finca en la nube, verla en varios celulares e invitar al ordeñador o al veterinario.</p>
      <button class="btn" type="button" id="nuEntrar">Entrar con mi correo</button></div>`;
  if (!n.fincaId) return `<div class="panel stack"><h2>Varios celulares y personas</h2>
      <p class="muted">Entró como <b>${esc(sesion.email)}</b>. Falta conectar esta app con una finca.</p>
      <button class="btn" type="button" id="nuFinca">Conectar finca</button>
      <button class="btn ghost" type="button" id="nuSalir">Salir de la cuenta</button></div>`;
  return `<div class="panel stack"><h2>Finca en la nube</h2>
      <div class="facts small muted"><div>Finca<b>${esc(n.fincaNombre)}</b></div><div>Su rol<b>${esc(ROLES[n.rol] || n.rol || "–")}</b></div><div>Última vez<b>${n.ultimaSync ? new Date(n.ultimaSync).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit" }) : "–"}</b></div></div>
      ${typeof navigator !== "undefined" && navigator.onLine === false ? `<p class="small" style="color:var(--warn,#a86b00)"><b>Sin señal ahora.</b> Puede seguir registrando: se envía cuando vuelva la señal${colaPend ? ` (${colaPend} ${colaPend === 1 ? "cambio esperando" : "cambios esperando"})` : ""}.</p>`
        : n.error ? `<p class="small" style="color:var(--bad)">Último intento con error: ${esc(n.error)}</p>` : `<p class="small muted">${colaPend ? `${colaPend} ${colaPend === 1 ? "cambio" : "cambios"} por enviar. ` : "Todo enviado. "}Los cambios se envían solos cuando hay señal.</p>`}
      <button class="btn" type="button" id="nuSync">Sincronizar ahora</button>
      ${n.rol === "dueno" ? `<button class="btn ghost" type="button" id="nuInvitar">Invitar a alguien</button>` : ""}
      <button class="btn ghost" type="button" id="nuMiembros">Ver quiénes están</button>
      <button class="btn ghost" type="button" id="nuCambiar">Cambiar de finca o agregar otra</button>
      <button class="btn ghost" type="button" id="nuRebajar">Volver a bajar todo de la nube</button>
      <button class="btn ghost" type="button" id="nuSalir">Salir de la cuenta</button>
      <p class="small muted">${esc(sesion.email)}</p></div>`;
}
function enlazarNube(el) {
  const b = (id, fn) => { const x = $(id, el); if (x) x.onclick = fn; };
  b("#nuEntrar", formEntrar); b("#nuFinca", elegirFinca); b("#nuSync", async () => { const c = await sincronizar({ silencioso: false }); toast(c ? `${c} cambios recibidos` : "Todo al día"); });
  b("#nuInvitar", formInvitar); b("#nuMiembros", verMiembros); b("#nuCambiar", cambiarFinca);
  b("#nuRebajar", async function () {
    confirmar(this, "Toque otra vez: este celular queda igual a la nube", async () => {
      if (navigator.onLine === false) return toast("Necesita señal");
      await sincronizar({ silencioso: false });
      if ((await leerCola()).length) return toast("Hay registros sin enviar. Intente cuando tenga buena señal.");
      const n = nubeCfg(); toast("Bajando todo de la nube…");
      await conectarFinca({ id: n.fincaId, nombre: n.fincaNombre, rol: n.rol }, "bajar");
      toast("Listo: este celular quedó igual a la nube"); render();
    });
  });
  b("#nuSalir", async function () { confirmar(this, "Toque otra vez para salir", async () => { try { await (await remoto()).salir(); } catch (e) {} sesion = null; await guardarNube({ fincaId: null, fincaNombre: "", rol: null, ultimoPull: null }); if (!memOnly) await tx("cola", "readwrite", (st) => st.clear()); toast("Salió de la cuenta. Los datos siguen en este celular."); render(); }); });
}
function formEntrar() {
  sheet(cab("Entrar con su correo") + `
    <p class="small muted">Le enviamos un código a su correo. No necesita contraseña.</p>
    <form id="fEn" class="stack"><label class="f">Correo<input id="enM" type="email" autocomplete="email" required placeholder="nombre@correo.com"></label><button class="btn" type="submit">Enviarme el código</button></form>
    <form id="fCo" class="stack" hidden><label class="f">Código que le llegó<input id="enC" class="big" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="000000"></label><button class="btn" type="submit">Entrar</button><p class="small muted">Si no le llega en un par de minutos, revise la carpeta de spam.</p></form>`, (s) => {
    let email = "";
    $("#fEn", s).onsubmit = async (ev) => { ev.preventDefault(); email = $("#enM", s).value.trim().toLowerCase();
      try { await (await remoto()).enviarCodigo(email); $("#fEn", s).hidden = true; $("#fCo", s).hidden = false; $("#enC", s).focus(); } catch (e) { toast("No se pudo enviar el código: " + e.message); } };
    $("#fCo", s).onsubmit = async (ev) => { ev.preventDefault();
      try { sesion = await (await remoto()).verificarCodigo(email, $("#enC", s).value.trim()); toast("Entró como " + sesion.email); if (nubeCfg().fincaId) { cerrar(); await guardarNube({ email: sesion.email, error: null }); sincronizar(); render(); } else elegirFinca(); } catch (e) { toast("Código incorrecto o vencido"); } };
  });
}
async function elegirFinca() {
  let fincas = []; try { fincas = await (await remoto()).misFincas(); } catch (e) { return toast("No se pudo consultar: " + e.message); }
  const hayLocal = S.animales.length || S.entregas.length;
  sheet(cab("Conectar finca") + `
    ${fincas.length ? `<div class="stack"><span class="eyebrow">Sus fincas en la nube</span>${fincas.map((f, i) => `<button class="card" type="button" data-fi="${i}"><b>${esc(f.nombre)}</b><span class="small muted">${esc(ROLES[f.rol] || f.rol)}</span></button>`).join("")}</div>` : ""}
    <div class="panel stack"><span class="eyebrow">Subir la finca de este celular</span>
      <p class="small muted">${hayLocal ? `Se sube "${esc(cfg().nombre || "Mi finca")}" con todo lo registrado aquí, y usted queda como dueño.` : "Crea la finca en la nube; usted queda como dueño."}</p>
      <button class="btn" type="button" id="cfSubir">Subir esta finca</button></div>
    <div class="panel stack"><span class="eyebrow">Me invitaron</span>
      <label class="f">Código de invitación<input id="cfCod" autocomplete="off" placeholder="Ej. 7F3A9C" style="text-transform:uppercase"></label>
      <button class="btn ghost" type="button" id="cfUnir">Unirme</button></div>`, (s) => {
    const conAviso = (f) => {
      if (!hayLocal) return guardarYcerrar(() => conectarFinca(f, "bajar"), "Finca conectada");
      sheet(cab("¿Qué hacemos con lo de este celular?") + `<p>Este celular tiene datos que no están en "${esc(f.nombre)}".</p>
        <button class="btn danger" type="button" id="cvB">Reemplazarlos por los de la nube</button>
        <button class="btn ghost" type="button" id="cvU">Juntar: subir lo de aquí a esa finca</button>`, (s2) => {
        $("#cvB", s2).onclick = () => guardarYcerrar(() => conectarFinca(f, "bajar"), "Finca conectada");
        $("#cvU", s2).onclick = () => guardarYcerrar(() => conectarFinca(f, "subir"), "Finca conectada y datos subidos");
      });
    };
    $$("[data-fi]", s).forEach((b) => (b.onclick = () => conAviso(fincas[b.dataset.fi])));
    $("#cfSubir", s).onclick = async () => { try { const id = await (await remoto()).crearFinca(cfg().nombre || "Mi finca"); guardarYcerrar(() => conectarFinca({ id, nombre: cfg().nombre || "Mi finca", rol: "dueno" }, "subir"), "Finca subida a la nube"); } catch (e) { toast("No se pudo crear: " + e.message); } };
    $("#cfUnir", s).onclick = async () => { const c = $("#cfCod", s).value.trim(); if (!c) return toast("Escriba el código");
      try { const r = await remoto(); const id = await r.unirse(c); const f = (await r.misFincas()).find((x) => x.id === id) || { id, nombre: "Finca", rol: "ordenador" }; conAviso(f); } catch (e) { toast(e.message); } };
  });
}
function formInvitar() {
  const n = nubeCfg();
  sheet(cab("Invitar a la finca") + `
    <p class="small muted">Elija qué podrá hacer la persona. El ordeñador y el veterinario registran el hato, la leche y la salud, pero no ven la plata (liquidaciones, costos ni precios).</p>
    <div class="opciones">${Object.entries(ROLES).map(([k, v]) => `<button type="button" class="chipbtn" data-r="${k}" aria-pressed="${k === "ordenador"}">${v}</button>`).join("")}</div>
    <button class="btn" type="button" id="inG">Crear código</button>
    <div id="inOut"></div>`, (s) => {
    let rol = "ordenador";
    $$("[data-r]", s).forEach((b) => (b.onclick = () => { rol = b.dataset.r; $$("[data-r]", s).forEach((y) => y.setAttribute("aria-pressed", y === b)); }));
    $("#inG", s).onclick = async () => {
      try {
        const cod = await (await remoto()).invitar(n.fincaId, rol);
        const msg = `Te invito a la finca ${n.fincaNombre} en Hato Claro como ${ROLES[rol].toLowerCase()}. Abre ${location.origin + location.pathname} , entra con tu correo en Más → Varios celulares y usa el código ${cod}`;
        $("#inOut", s).innerHTML = `<div class="panel stack" style="text-align:center"><span class="eyebrow">Código (vale 7 días, un solo uso)</span><b class="num" style="font-size:2.2rem;letter-spacing:.2em">${esc(cod)}</b>
          <button class="btn" type="button" id="inC">${navigator.share ? "Enviar por WhatsApp u otra app" : "Copiar mensaje"}</button><p class="small muted" style="user-select:all">${esc(msg)}</p></div>`;
        $("#inC", s).onclick = async () => { try { if (navigator.share) await navigator.share({ text: msg }); else { await navigator.clipboard.writeText(msg); toast("Mensaje copiado"); } } catch (e) {} };
      } catch (e) { toast(e.message); }
    };
  });
}
async function verMiembros() {
  const n = nubeCfg(); let lista = [];
  try { lista = await (await remoto()).miembros(n.fincaId); } catch (e) { return toast(e.message); }
  sheet(cab("Personas en " + esc(n.fincaNombre)) + `<div class="stack">${lista.map((m) => `<div class="row spread"><span>${esc(m.email)}<br><span class="small muted">${esc(ROLES[m.rol] || m.rol)}</span></span>${n.rol === "dueno" && m.email !== sesion.email ? `<button class="btn ghost sm" type="button" data-u="${esc(m.user_id)}">Quitar</button>` : ""}</div>`).join("")}</div>`, (s) => {
    $$("[data-u]", s).forEach((b) => (b.onclick = function () { confirmar(this, "¿Seguro?", async () => { try { await (await remoto()).quitar(n.fincaId, b.dataset.u); toast("Persona quitada"); verMiembros(); } catch (e) { toast(e.message); } }); }));
  });
}

/* ---------- carne: pesajes, ganancia diaria de peso y ceba ---------- */
const cfgCarne = () => ({ pesoObjetivo: 450, gdpMin: 300, ...(S.config.find((c) => c.id === "carne") || {}), id: "carne" });
const mismoArete = (a, b) => { a = sinTildes(String(a).toLowerCase()); b = sinTildes(String(b).toLowerCase()); return a === b || (/^\d+$/.test(a) && /^\d+$/.test(b) && Number(a) === Number(b)); };
const nombreVisible = (a) => a.nombre || (/^\d/.test(a.arete) ? "Sin nombre" : "");
const toros = () => S.animales.filter((a) => a.sexo === "M" && a.estado === "toro").sort(porArete);
const nombreServicio = (e) => { const t = e.toro && S.animales.find((a) => a.arete === e.toro); const m = e.metodo || (/pajilla|insemin/i.test(e.nota || "") ? "ia" : /toro/i.test(e.nota || "") ? "monta" : null); if (!e.metodo && m) return m === "ia" ? "Inseminación" : "Monta"; return e.metodo === "monta" ? `Monta${e.toro ? " · toro " + e.toro + (t && t.nombre ? " " + t.nombre : "") : ""}` : e.metodo === "ia" ? "Inseminación" : "Servicio"; };
const esCarne = (a) => a.estado !== "vendida" && (a.estado === "ceba" || a.proposito === "carne" || (a.sexo === "M" && a.estado !== "toro"));
function pesajes(arete) {
  const ev = S.eventos.filter((e) => e.arete === arete && e.tipo === "peso" && e.kg).map((e) => ({ fecha: e.fecha, kg: e.kg }));
  const an = S.animales.find((a) => a.arete === arete);
  if (an && an.peso && an.pesoFecha && !ev.some((e) => e.fecha === an.pesoFecha)) ev.push({ fecha: an.pesoFecha, kg: an.peso });
  return ev.sort((a, b) => (a.fecha < b.fecha ? -1 : 1));
}
function gananciaAnimal(an, objetivoLote) {
  const p = pesajes(an.arete), c = cfgCarne();
  const ult = p[p.length - 1] || null, ant = p.length > 1 ? p[p.length - 2] : null, pri = p[0] || null;
  const gdp = ult && ant && diff(ult.fecha, ant.fecha) > 0 ? ((ult.kg - ant.kg) / diff(ult.fecha, ant.fecha)) * 1000 : null;
  const gdpTotal = ult && pri && diff(ult.fecha, pri.fecha) > 0 ? ((ult.kg - pri.kg) / diff(ult.fecha, pri.fecha)) * 1000 : null;
  const ritmo = gdp != null && gdp > 50 ? gdp : gdpTotal != null && gdpTotal > 50 ? gdpTotal : null;
  const objetivo = objetivoLote || an.pesoObjetivo || c.pesoObjetivo;
  const pesoHoy = ult && ritmo ? ult.kg + (ritmo / 1000) * Math.max(0, diff(hoy(), ult.fecha)) : ult ? ult.kg : null;
  const faltan = pesoHoy != null ? Math.max(0, objetivo - pesoHoy) : null;
  const diasFaltan = faltan != null && ritmo ? Math.ceil(faltan / (ritmo / 1000)) : null;
  return { p, ult, gdp, gdpTotal, ritmo, objetivo, pesoHoy, faltan, diasFaltan, listo: pesoHoy != null && pesoHoy >= objetivo, fechaSalida: diasFaltan != null ? add(hoy(), diasFaltan) : null, sinPesar: !ult, viejo: ult ? diff(hoy(), ult.fecha) > 45 : false };
}
function alertasCarne() {
  const out = [], c = cfgCarne();
  S.animales.filter((a) => esCarne(a) && enSel(a)).forEach((an) => {
    const g = gananciaAnimal(an), nom = `<span class="quien">${esc(an.arete)}${an.nombre ? " · " + esc(an.nombre) : ""}</span>`;
    if (g.listo) out.push({ k: "info", o: 13, h: `${nom}<span>Llegó al peso objetivo (${nf(g.objetivo)} kg; va en unos ${nf(g.pesoHoy)} kg). Ya lo puede vender.</span>` });
    else if (g.gdp != null && g.gdp < c.gdpMin && g.p.length >= 2) out.push({ k: "", o: 14, h: `${nom}<span>Está ganando solo ${nf(g.gdp)} g por día entre los dos últimos pesajes. Revise parásitos, comida y salud.</span>` });
  });
  return out;
}
function vCarne(el) {
  const c = cfgCarne(), lote = S.animales.filter((a) => esCarne(a) && enSel(a)).sort(porArete);
  const plata = puedeVerPlata(); const filas = lote.map((an) => ({ an, g: gananciaAnimal(an), v: plata ? valorAnimal(an) : null }));
  const conGdp = filas.filter((f) => f.g.ritmo != null);
  const gdpLote = conGdp.length ? avg(conGdp.map((f) => f.g.ritmo)) : null;
  const kgMes = conGdp.reduce((s, f) => s + (f.g.ritmo / 1000) * 30, 0);
  const pGordo = precioKg("gordo");
  const cons = consumoCeba(), kgDiaLote = conGdp.reduce((s, f) => s + f.g.ritmo / 1000, 0);
  const conv = cons.kgDia && kgDiaLote ? cons.kgDia / kgDiaLote : null, costoKg = conv && cons.precioKg ? conv * cons.precioKg : null;
  el.innerHTML = `
    <div class="row spread"><h2>Levante y ceba · ${lote.length}</h2><button class="btn sm" id="caPesar" type="button" ${lote.length ? "" : "disabled"}>Pesar lote</button></div>
    ${lote.length ? `<div class="kpis">
      <div class="kpi"><span class="eyebrow">Ganancia diaria del lote</span><b>${gdpLote != null ? nf(gdpLote) + " g" : "–"}</b><span class="small muted">${conGdp.length} de ${lote.length} con 2 o más pesajes</span></div>
      <div class="kpi"><span class="eyebrow">Kilos que gana al mes</span><b>${kgMes ? nf(kgMes) + " kg" : "–"}</b><span class="small muted">${kgMes && pGordo && plata ? "≈ " + pesos(kgMes * pGordo.v) + " en pie" : "&nbsp;"}</span></div>
      <div class="kpi"><span class="eyebrow">Listos para vender</span><b>${filas.filter((f) => f.g.listo).length}</b><span class="small muted">objetivo ${nf(c.pesoObjetivo)} kg</span></div>
      ${plata ? `<div class="kpi"><span class="eyebrow">Valor del lote</span><b>${pesos(filas.reduce((s, f) => s + (f.v ? f.v.valor : 0), 0))}</b><span class="small muted">${filas.filter((f) => f.g.sinPesar).length ? filas.filter((f) => f.g.sinPesar).length + " sin pesar" : "con pesos medidos"}</span></div>` : ""}
    </div>
    <div class="panel stack"><div class="row spread"><h3>Alimento</h3><button class="btn ghost sm" id="caAli" type="button">${cons.kgDia ? "Cambiar" : "Registrar consumo"}</button></div>
      ${cons.kgDia ? `<div class="kpis">
        <div class="kpi"><span class="eyebrow">Consumo diario</span><b>${nf(cons.kgDia)} kg</b><span class="small muted">${lote.length ? nf(cons.kgDia / lote.length, 1) + " kg por animal" : "&nbsp;"}</span></div>
        <div class="kpi"><span class="eyebrow">Comida por kilo ganado</span><b>${conv ? nf(conv, 1) + " kg" : "–"}</b><span class="small muted">${conv ? "de alimento por cada kg que suben" : "falta pesar dos veces"}</span></div>
        ${plata ? `<div class="kpi"><span class="eyebrow">Costo por kilo ganado</span><b style="color:var(${costoKg && pGordo ? (costoKg < pGordo.v ? "--ok" : "--bad") : "--fg"})">${costoKg ? pesos(costoKg) : "–"}</b><span class="small muted">${costoKg && pGordo ? (costoKg < pGordo.v ? "menos" : "más") + " de lo que pagan el kg en pie (" + pesos(pGordo.v) + ")" : cons.precioKg ? "&nbsp;" : "ponga el precio del alimento"}</span></div>
        <div class="kpi"><span class="eyebrow">Alimento al mes</span><b>${cons.precioKg ? pesos(cons.kgDia * cons.precioKg * 30) : "–"}</b><span class="small muted">${nf(cons.kgDia * 30)} kg al mes</span></div>` : ""}
      </div>` : `<p class="small muted">Anote cuántos kilos de alimento (concentrado, silo, heno…) le dan al día a todo el lote. Con eso la app calcula cuánta comida se necesita por cada kilo que suben${plata ? " y cuánto cuesta cada kilo ganado" : ""}.</p>`}
    </div>
    <div class="panel stack"><div class="row spread"><h3>Por animal</h3><button class="btn ghost sm" id="caCfg" type="button">Metas</button></div>
      <div class="tablewrap"><table><tr><th>Animal</th><th class="r">Peso actual</th><th class="r">Gana/día</th>${cons.kgDia ? '<th class="r">Come/día</th>' : ""}<th class="r">Hoy ≈</th><th>Sale</th>${plata ? '<th class="r">Valor</th>' : ""}</tr>
      ${filas.map(({ an, g, v }) => `<tr data-a="${esc(an.arete)}" style="cursor:pointer"><td><span class="tag">${esc(an.arete)}</span> ${esc(an.nombre || "")}<br><span class="small muted">${esc(an.sexo === "M" ? "Macho" : "Hembra")} · ${edadTxt(an.nacimiento)}</span></td>
        <td class="r">${g.ult ? nf(g.ult.kg) + " kg<br><span class='small muted'>" + fmt(g.ult.fecha) + "</span>" : "<span class='muted'>sin pesar</span>"}</td>
        <td class="r" style="color:var(${g.gdp != null && g.gdp < c.gdpMin ? "--bad" : "--fg"})">${g.gdp != null ? nf(g.gdp) + " g" : g.gdpTotal != null ? nf(g.gdpTotal) + " g" : "–"}</td>
        ${cons.kgDia ? `<td class="r">${nf(cons.kgDia / lote.length, 1)} kg</td>` : ""}
        <td class="r">${g.pesoHoy != null ? nf(g.pesoHoy) + " kg" : "–"}</td>
        <td>${g.listo ? '<span class="chip pren">Listo</span>' : g.fechaSalida ? fmt(g.fechaSalida) : "–"}</td>
        ${plata ? `<td class="r">${v ? pesos(v.valor) : "–"}</td>` : ""}</tr>`).join("")}
      </table></div>
      <p class="small muted">"Gana/día" es la ganancia entre los dos últimos pesajes. "Hoy ≈" y la fecha de salida se proyectan con ese ritmo hasta el peso objetivo. Pese cada 30 días, con báscula o cinta, para que el cálculo sea confiable.</p>
    </div>` : `<div class="empty">Aquí aparecen los machos, novillos y animales marcados como de carne o en levante y ceba. Póngales "Levante / ceba" como estado o "Carne" como propósito en la ficha.</div>`}`;
  const b = $("#caPesar", el); if (b) b.onclick = () => formPesajeLote(lote);
  const ali = $("#caAli", el); if (ali) ali.onclick = formConsumoCeba;
  const cf = $("#caCfg", el); if (cf) cf.onclick = formMetasCarne;
  $$("tr[data-a]", el).forEach((tr) => (tr.onclick = () => detalle(tr.dataset.a)));
}
const claveConsumo = () => (hatoValido() ? hatoSel : "todos");
const consumoCeba = () => ({ kgDia: null, precioKg: null, ...((cfgCarne().consumo || {})[claveConsumo()] || {}) });
function formConsumoCeba() {
  const c = cfgCarne(), x = consumoCeba(), plata = puedeVerPlata();
  sheet(cab("Alimento del lote") + `<form id="fCo" class="grid2">
    <label class="f">Kilos de alimento al día (todo el lote)<input id="coK" inputmode="decimal" value="${x.kgDia ?? ""}" placeholder="Ej. 120"></label>
    ${plata ? `<label class="f">Precio por kilo de alimento ($)<input id="coP" inputmode="numeric" value="${x.precioKg ?? ""}" placeholder="Ej. 1.800"></label>` : ""}
    <p class="small muted full">Si son varios alimentos, sume los kilos y use el precio promedio. Un bulto de 40 kg a $72.000 son $1.800 por kilo.${hatoValido() ? ` Esto queda para ${esc(nombreHato(hatoSel))}.` : ""}</p>
    <button class="btn full" type="submit">Guardar</button></form>`, (s) => {
    $("#fCo", s).onsubmit = (ev) => { ev.preventDefault();
      const kg = pn($("#coK", s).value), pi = $("#coP", s), pr = pi ? pint(pi.value) : x.precioKg;
      guardarYcerrar(() => save("config", { ...c, consumo: { ...(c.consumo || {}), [claveConsumo()]: { kgDia: kg || null, precioKg: pr || null } } }), "Consumo guardado");
    };
  });
}
function formMetasCarne() {
  const c = cfgCarne();
  sheet(cab("Metas de ceba") + `<form id="fMc" class="grid2">
    <label class="f">Peso objetivo de venta (kg)<input id="mcP" inputmode="numeric" value="${c.pesoObjetivo}"></label>
    <label class="f">Ganancia mínima esperada (g/día)<input id="mcG" inputmode="numeric" value="${c.gdpMin}"></label>
    <p class="small muted full">Si un animal gana menos que eso entre dos pesajes, la app le avisa. Cada animal puede tener su propio peso objetivo en su ficha.</p>
    <button class="btn full" type="submit">Guardar</button></form>`, (s) => {
    $("#fMc", s).onsubmit = (ev) => { ev.preventDefault(); guardarYcerrar(() => save("config", { ...c, pesoObjetivo: pint($("#mcP", s).value) || 450, gdpMin: pint($("#mcG", s).value) || 300 }), "Metas guardadas"); };
  });
}
function formPesajeLote(loteIn, minGdp, objetivoLote) {
  const lote = [...(loteIn || S.animales.filter(esCarne))].sort(porArete); if (!lote.length) return toast("No hay animales para pesar");
  const gMin = minGdp ?? cfgCarne().gdpMin;
  sheet(cab("Pesar lote") + `
    <div class="opciones"><button type="button" class="chipbtn" data-m="bascula" aria-pressed="true">Báscula (kg)</button><button type="button" class="chipbtn" data-m="cinta" aria-pressed="false">Cinta (cm de pecho)</button></div>
    <label class="f">Fecha<input type="date" id="plF" value="${hoy()}" max="${hoy()}"></label>
    <div class="tablewrap"><table><tr><th>Animal</th><th class="r">Anterior</th><th class="r" id="plCol">Kg hoy</th><th class="r">Gana/día</th></tr>
      ${lote.map((an) => { const g = gananciaAnimal(an, objetivoLote); return `<tr data-a="${esc(an.arete)}"><td><span class="tag">${esc(an.arete)}</span> ${esc(an.nombre || "")}</td><td class="r small">${g.ult ? nf(g.ult.kg) + " kg<br>" + fmt(g.ult.fecha) : "–"}</td><td class="r"><input class="lt" inputmode="decimal" style="width:5.5em;text-align:right" aria-label="Peso de ${esc(an.arete)}"></td><td class="r small" data-gdp>–</td></tr>`; }).join("")}
    </table></div>
    <button class="btn" type="button" id="plOk">Guardar pesajes</button>`, (s) => {
    let modo = "bascula";
    const kgDe = (v) => { const n = pn(v); return n == null ? null : modo === "cinta" ? pesoCinta(n) : Math.round(n); };
    const recalc = () => $$("tr[data-a]", s).forEach((tr) => {
      const an = S.animales.find((a) => a.arete === tr.dataset.a), g = gananciaAnimal(an), kg = kgDe($("input", tr).value), f = $("#plF", s).value;
      const cel = $("[data-gdp]", tr);
      if (kg && g.ult && diff(f, g.ult.fecha) > 0) { const v = ((kg - g.ult.kg) / diff(f, g.ult.fecha)) * 1000; cel.textContent = `${nf(v)} g${modo === "cinta" ? ` (${nf(kg)} kg)` : ""}`; cel.style.color = `var(${v < gMin ? "--bad" : "--ok"})`; }
      else cel.textContent = kg && modo === "cinta" ? `≈ ${nf(kg)} kg` : "–";
    });
    $$("[data-m]", s).forEach((b) => (b.onclick = () => { modo = b.dataset.m; $$("[data-m]", s).forEach((y) => y.setAttribute("aria-pressed", y === b)); $("#plCol", s).textContent = modo === "cinta" ? "Pecho (cm)" : "Kg hoy"; recalc(); }));
    $$("tr[data-a] input", s).forEach((i) => (i.oninput = recalc)); $("#plF", s).onchange = recalc;
    $("#plOk", s).onclick = () => {
      const f = $("#plF", s).value;
      const datos = $$("tr[data-a]", s).map((tr) => ({ ar: tr.dataset.a, raw: $("input", tr).value, kg: kgDe($("input", tr).value) })).filter((d) => d.kg && d.kg > 20 && d.kg < 1500);
      if (!datos.length) return toast("Escriba al menos un peso");
      guardarYcerrar(async () => {
        for (const d of datos) {
          const an = S.animales.find((a) => a.arete === d.ar);
          await save("eventos", { id: uid(), arete: d.ar, tipo: "peso", fecha: f, kg: d.kg, nota: modo === "cinta" ? `Cinta: ${d.raw} cm` : "Báscula" });
          if (!an.pesoFecha || f >= an.pesoFecha) await save("animales", { ...an, peso: d.kg, pesoFecha: f, pesoMetodo: modo });
        }
      }, `${datos.length} pesajes guardados`);
    };
  });
}

/* ---------- palpación, hoja de vida y registros ---------- */
const quienSoy = () => { try { return (sesion && sesion.email) || nubeCfg().email || null; } catch (e) { return null; } };
const mesesTxt = (m) => { if (m == null) return ""; if (m < 1) return "menos de 1 mes"; const f = Math.floor(m), medio = m - f >= 0.5; return `${f} ${f === 1 ? "mes" : "meses"}${medio ? " y medio" : ""}`; };
function ordinalParto(e) {
  const an = S.animales.find((a) => a.arete === e.arete);
  return evDe(e.arete).filter((x) => x.tipo === "parto").findIndex((x) => x.id === e.id) + 1 + ((an && an.partosPrevios) || 0);
}
function etiquetaEvento(e) {
  if (e.tipo === "obs") return e.obs || "Observación";
  if (e.tipo === "parto") return `${ordinalParto(e)}.º parto`;
  if (e.tipo === "servicio") return nombreServicio(e);
  if (e.tipo === "prenez") return `Palpación: cargada${e.meses ? " de " + mesesTxt(e.meses) : ""}`;
  if (e.tipo === "vacia") return "Palpación: vacía";
  if (e.tipo === "movimiento") return `Pasó ${e.de ? "de " + (nombreHato(e.de) || "otro hato") + " " : ""}a ${nombreHato(e.a) || "su hato"}`;
  return TIPOS[e.tipo] || e.tipo;
}
function detalleEv(e) {
  return [e.cria ? "cría " + e.cria : "", e.producto || "", e.retiroHasta ? "retiro hasta " + fmt(e.retiroHasta) : "", e.kg ? nf(e.kg) + " kg" : "", e.litros ? nf(e.litros, 1) + " L" : "",
    e.tipo === "salud" && e.posibles ? "posibles: " + (e.posibles.slice(0, 3).join(", ") || "sin coincidencias") : "",
    e.quien ? "palpó " + e.quien : "", e.nota || "", e.por ? "por " + e.por.split("@")[0] : ""].filter(Boolean).join(" · ");
}
function padreDe(an) {
  if (!an.madre || !an.nacimiento) return null;
  const sv = S.eventos.filter((e) => e.arete === an.madre && e.tipo === "servicio" && diff(an.nacimiento, e.fecha) >= 255 && diff(an.nacimiento, e.fecha) <= 300).sort((a, b) => (a.fecha < b.fecha ? -1 : 1)).pop();
  if (!sv) return null;
  if (sv.toro) { const t = S.animales.find((a) => a.arete === sv.toro); return `Toro ${sv.toro}${t && t.nombre ? " " + t.nombre : ""}`; }
  return sv.metodo === "ia" ? `Inseminación${sv.nota ? " · " + sv.nota : ""}` : sv.nota || null;
}
function estadoRepro(an, c) {
  if (an.sexo === "M" || ["ternera", "vendida"].includes(an.estado)) return null;
  const h = hoy();
  if (c.prenada) return `Cargada${c.servPren ? " de " + mesesTxt(diff(h, c.servPren) / 30.4) : ""}`;
  const dx = S.eventos.filter((e) => e.arete === an.arete && e.tipo === "vacia" && (!c.ultParto || e.fecha >= c.ultParto)).sort((a, b) => (a.fecha < b.fecha ? -1 : 1)).pop();
  if (dx && (!c.ultServ || dx.fecha >= c.ultServ.fecha)) return `Vacía (palpada el ${fmt(dx.fecha)})`;
  if (c.ultServ && (!c.ultParto || c.ultServ.fecha > c.ultParto)) return `Servida hace ${diff(h, c.ultServ.fecha)} días, sin palpar`;
  return "Sin servicio";
}
function buscarAnimalDicho(texto) {
  let t = palabrasANumeros(sinTildes(String(texto).toLowerCase())).replace(/[.,;:¿?¡!]/g, " ").replace(/\s+/g, " ").trim();
  const cmd = /^(?:abr\w*|ver|vea|mostrar|muestr\w*|buscar?|busque|ensen\w*|informacion|datos|hoja de vida|historia|historial|ficha|como (?:esta|va)|de|del|la|el|a|vaca|animal|novillo|novilla|toro|ternero|ternera|res|numero|chapeta|me|por favor)\s+/;
  let prev; do { prev = t; t = t.replace(cmd, ""); } while (t !== prev);
  t = t.replace(/\s+por favor$/, "").trim();
  if (/^\d{1,6}$/.test(t)) { const a = S.animales.find((x) => x.estado !== "vendida" && mismoArete(x.arete, t)) || S.animales.find((x) => mismoArete(x.arete, t)); return a ? a.arete : null; }
  const igual = (x) => (x.nombre && sinTildes(x.nombre.toLowerCase()) === t) || (/\D/.test(x.arete) && sinTildes(x.arete.toLowerCase()) === t);
  const a = S.animales.find((x) => x.estado !== "vendida" && igual(x)) || S.animales.find(igual);
  return a ? a.arete : null;
}
function escuchar(btn, alTerminar, opt = {}) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return toast("Este celular no permite dictar aquí. Use el micrófono del teclado.");
  if (reconocedor && opt.continuo) { try { reconocedor.stop(); } catch (e) {} return; }
  try { if (reconocedor) reconocedor.abort(); } catch (e) {}
  const r = new SR(); reconocedor = r; r.lang = "es-CO"; r.interimResults = false; r.continuous = !!opt.continuo;
  const txt0 = btn.textContent; btn.textContent = opt.continuo ? "⏹ Escuchando… toque para terminar" : "Escuchando… hable ahora"; if (!opt.continuo) btn.disabled = true;
  let final = "";
  r.onresult = (ev) => { for (let i = ev.resultIndex; i < ev.results.length; i++) if (ev.results[i].isFinal) { final += ev.results[i][0].transcript + " "; if (opt.continuo) { alTerminar(ev.results[i][0].transcript); } } };
  r.onerror = (ev) => toast(ev.error === "not-allowed" ? "Permita el micrófono para hablarle a la app" : ev.error === "network" ? "El dictado necesita señal. Use el micrófono del teclado." : ev.error === "no-speech" ? "No se escuchó nada" : "No se escuchó bien, intente otra vez");
  r.onend = () => { btn.textContent = txt0; btn.disabled = false; reconocedor = null; if (!opt.continuo && final.trim()) alTerminar(final.trim()); };
  try { r.start(); } catch (e) { btn.textContent = txt0; btn.disabled = false; reconocedor = null; }
}

/* hoja de vida */
function hojaVida(arete) {
  const an = S.animales.find((a) => a.arete === arete); if (!an) return toast("No encontré el animal " + arete);
  const c = ciclo(an), ev = evDe(arete), h = hoy(), hembra = an.sexo !== "M";
  const partos = ev.filter((e) => e.tipo === "parto");
  const repro = ev.filter((e) => ["servicio", "prenez", "vacia", "celo", "secado"].includes(e.tipo)).reverse(), ruta = ev.filter((e) => e.tipo === "movimiento").reverse();
  const salud = ev.filter((e) => ["tratamiento", "vacuna", "salud", "obs"].includes(e.tipo)).reverse();
  const pesosEv = ev.filter((e) => e.tipo === "peso").reverse(), lecheEv = ev.filter((e) => e.tipo === "leche").reverse();
  const crias = S.animales.filter((a) => a.madre === arete).sort(porArete);
  const hermanos = an.madre ? S.animales.filter((a) => a.madre === an.madre && a.arete !== arete).sort(porArete) : [];
  const madre = an.madre && S.animales.find((a) => a.arete === an.madre), padre = padreDe(an), est = estadoRepro(an, c);
  const ieps = iepsDe(arete);
  const intervalo = ieps.length ? Math.round(avg(ieps)) : null, ultIep = ieps.length ? ieps[ieps.length - 1] : null;
  const iepTxt = intervalo ? `${intervalo} días (${nf(intervalo / 30.4, 1)} meses)${ieps.length > 1 ? ` · el último ${ultIep}` : ""}` : null;
  const w = pesoAnimal(an), r = retiro(arete), foto = fotoDe(arete), lv = an.estado === "lactancia" ? litrosVaca(an) : null, pp1 = primerParto(an);
  const tag = (x) => `<button type="button" class="tagbtn" data-hv="${esc(x.arete)}"><span class="tag">${esc(x.arete)}</span> ${esc(x.nombre || "")}</button>`;
  const linea = (e) => { const d = detalleEv(e); return `<div><span class="small muted">${fmt(e.fecha)}</span> · <b>${esc(etiquetaEvento(e))}</b>${d ? `<br><span class="small muted">${esc(d)}</span>` : ""}${botonEv(e)}</div>`; };
  const seccion = (titulo, lista, max = 12) => lista.length ? `<div class="panel stack"><span class="eyebrow">${titulo}</span><div class="timeline">${lista.slice(0, max).map(linea).join("")}</div>${lista.length > max ? `<span class="small muted">y ${lista.length - max} registros más antiguos</span>` : ""}</div>` : "";
  sheet(`<div class="row spread"><div class="row" style="gap:8px"><span class="tag">${esc(an.arete)}</span><h2>${esc(nombreVisible(an))}</h2></div><button class="btn ghost sm" data-close type="button">Cerrar</button></div>
    ${foto ? `<button type="button" class="hv-foto" id="hvFoto" aria-label="Cambiar foto"><img src="${foto.img}" alt="Foto de ${esc(an.arete)}"></button>` : `<button type="button" class="hv-foto vacia" id="hvFoto">${ICONO_RES}<span>Agregar foto</span></button>`}
    <div class="row spread"><span class="eyebrow">Hoja de vida${hatosLista().length ? " · " + esc(textoHato(an)) : ""}</span><div>${chips(an, c)}</div></div>
    ${an.revisar ? `<div class="alerta"><span class="quien">Por revisar</span><span>${esc(an.revisar)}</span></div>` : ""}
    <div class="facts">
      <div>Estado<b>${esc(ESTADOS[an.estado] || an.estado)}</b></div><div>Edad<b>${edadTxt(an.nacimiento)}</b></div><div>Raza<b>${esc(an.raza || "–")}</b></div>
      ${est ? `<div style="grid-column:span 2">Reproducción<b>${esc(est)}</b></div><div>Partos<b>${c.nPartos}</b></div>
      <div>${c.fpp ? "Parto probable" : "Último parto"}<b>${c.fpp ? fmt(c.fpp) : c.ultParto ? fmt(c.ultParto) : "–"}</b></div><div>Días en leche<b>${c.del ?? "–"}</b></div><div>Leche<b>${lv ? nf(lv.l, 1) + " L/día" + (lv.medido ? "" : "*") : "–"}</b></div>
      ${iepTxt ? `<div style="grid-column:span 3">Intervalo entre partos<b>${esc(iepTxt)}</b></div>` : ""}
      ${pp1 ? `<div style="grid-column:span 3">Edad al primer parto<b>${esc(pp1.txt)}</b></div>` : ""}` : `<div>Peso<b>${nf(w.kg)} kg</b></div><div>Madre<b>${esc(an.madre || "–")}</b></div><div>Padre<b>${esc(padre || "–")}</b></div>`}
    </div>
    <details class="hv-mas"><summary class="btn ghost block">Ver historia completa</summary><div class="stack" style="margin-top:12px">
    ${r ? `<div class="alerta bad"><span class="quien">Leche en retiro</span><span>No entregar hasta el ${fmt(r.retiroHasta)} inclusive${r.producto ? " · " + esc(r.producto) : ""}.</span></div>` : ""}
    <div class="facts small muted">
      <div>Raza<b>${esc(an.raza || "–")}</b></div><div>Sexo<b>${hembra ? "Hembra" : "Macho"}</b></div><div>Edad<b>${edadTxt(an.nacimiento)}</b></div>
      <div>Nació<b>${an.nacimiento ? fmt(an.nacimiento) : "–"}</b></div><div>Origen<b>${an.origen === "comprada" ? "Comprada" : "De la finca"}</b></div><div>Peso<b>${nf(w.kg)} kg${w.aprox ? " aprox." : ""}</b></div>
      <div>Madre<b>${madre ? tag(madre) : esc(an.madre || "–")}</b></div><div style="grid-column:span 2">Padre<b>${esc(padre || "–")}</b></div>
    </div>
    ${est ? `<div class="panel stack"><span class="eyebrow">Reproducción</span>
      <div class="facts small muted"><div>Estado<b>${esc(est)}</b></div><div>Partos<b>${c.nPartos}</b></div><div>Último parto<b>${c.ultParto ? fmt(c.ultParto) : "–"}</b></div>
        <div>Parto probable<b>${c.fpp ? fmt(c.fpp) : "–"}</b></div><div>Días abiertos<b>${c.dAbiertos ?? "–"}</b></div><div>Intervalo entre partos<b>${intervalo ? intervalo + " días" : "–"}</b></div>
        <div style="grid-column:span 3">Edad al primer parto<b>${pp1 ? esc(pp1.txt) + " · " + fmt(pp1.fecha) : an.partosPrevios ? "– (parió antes de usar la app)" : !an.nacimiento ? "– (falta la fecha de nacimiento)" : "–"}</b></div></div>
      ${partos.length ? `<div class="timeline">${[...partos].reverse().map((p) => { const cr = p.cria && S.animales.find((a) => a.arete === p.cria); return `<div><span class="small muted">${fmt(p.fecha)}</span> · <b>${ordinalParto(p)}.º parto</b>${p.cria ? ` · cría ${cr ? tag(cr) : esc(p.cria)}${cr ? " " + (cr.sexo === "M" ? "macho" : "hembra") : ""}` : ""}${botonEv(p)}</div>`; }).join("")}</div>` : ""}
      ${an.partosPrevios ? `<span class="small muted">${an.partosPrevios} partos antes de usar la app.</span>` : ""}
    </div>` : ""}
    ${seccion("Servicios y palpaciones", repro)}
    ${seccion("Salud, tratamientos y vacunas", salud)}
    ${seccion("Por dónde ha estado", ruta, 10)}
    ${seccion("Control lechero", lecheEv, 6)}
    ${seccion("Pesajes", pesosEv, 6)}
    ${crias.length ? `<div class="panel stack"><span class="eyebrow">Crías · ${crias.length}</span><div class="opciones">${crias.map(tag).join("")}</div></div>` : ""}
    ${hermanos.length ? `<div class="panel stack"><span class="eyebrow">Hermanos de madre · ${hermanos.length}</span><div class="opciones">${hermanos.map(tag).join("")}</div></div>` : ""}
    </div></details>
    <div class="row"><button class="btn" type="button" id="hvFicha">Registrar algo</button><button class="btn ghost" type="button" id="hvCompartir">Enviar por WhatsApp</button></div>`,
  (s) => {
    $$("[data-hv]", s).forEach((b) => (b.onclick = () => hojaVida(b.dataset.hv)));
    $$("[data-ev]", s).forEach((b) => (b.onclick = () => formEditarEvento(S.eventos.find((x) => x.id === b.dataset.ev), () => hojaVida(arete))));
    $("#hvFoto", s).onclick = () => opcionesFoto(an, () => hojaVida(arete));
    $("#hvFicha", s).onclick = () => detalle(arete);
    $("#hvCompartir", s).onclick = () => {
      const L = [`*Hoja de vida · ${an.arete}${an.nombre ? " " + an.nombre : ""}*`, `${an.raza || "Raza sin dato"} · ${hembra ? "Hembra" : "Macho"} · ${edadTxt(an.nacimiento)} · ${ESTADOS[an.estado] || an.estado}`];
      if (an.madre || padre) L.push(`Madre: ${an.madre || "–"} · Padre: ${padre || "–"}`);
      if (pp1) L.push(`Edad al primer parto: ${pp1.txt}`);
      if (iepTxt) L.push(`Intervalo entre partos: ${iepTxt}`);
      if (est) { L.push(`Partos: ${c.nPartos}${c.ultParto ? " · último " + fmt(c.ultParto) : ""}`); L.push(`Estado: ${est}${c.fpp ? " · parto probable " + fmt(c.fpp) : ""}`); }
      if (r) L.push(`Leche en retiro hasta ${fmt(r.retiroHasta)}`);
      if (repro.length) { L.push("", "Servicios y palpaciones:"); repro.slice(0, 6).forEach((e) => L.push(`- ${fmt(e.fecha)}: ${etiquetaEvento(e)}`)); }
      if (salud.length) { L.push("", "Salud:"); salud.slice(0, 6).forEach((e) => { const d = detalleEv(e); L.push(`- ${fmt(e.fecha)}: ${etiquetaEvento(e)}${d ? " (" + d + ")" : ""}`); }); }
      L.push("", "Enviado desde Hato Claro");
      const texto = L.join("\n");
      if (navigator.share) navigator.share({ title: "Hoja de vida " + an.arete, text: texto }).catch(() => {});
      else window.open("https://wa.me/?text=" + encodeURIComponent(texto), "_blank");
    };
  });
}
function formBuscar() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  sheet(cab("Hoja de vida") + `<p class="small muted">Diga o escriba el número o el nombre del animal.</p>
    ${SR ? `<button class="btn block" type="button" id="bMic">🎙 Tocar y decir el número</button>` : ""}
    <input type="search" id="bTxt" placeholder="Número o nombre" autocomplete="off" aria-label="Buscar animal">
    <div id="bRes" class="lista"></div>`, (s) => {
    const pintar = (t0) => {
      const t = sinTildes(String(t0).toLowerCase().trim());
      const l = t ? S.animales.filter((a) => sinTildes(a.arete.toLowerCase()).includes(t) || sinTildes((a.nombre || "").toLowerCase()).includes(t)).sort(porArete).slice(0, 20) : [];
      $("#bRes", s).innerHTML = l.map((a) => `<button class="card" type="button" data-a="${esc(a.arete)}"><div class="row" style="gap:8px"><span class="tag">${esc(a.arete)}</span><h3>${esc(nombreVisible(a))}</h3></div><div>${chips(a, ciclo(a))}</div></button>`).join("") || (t ? `<p class="muted">No hay ningún animal con "${esc(t0)}".</p>` : "");
      $$("#bRes [data-a]", s).forEach((b) => (b.onclick = () => hojaVida(b.dataset.a)));
    };
    $("#bTxt", s).oninput = (e) => pintar(e.target.value);
    const mic = $("#bMic", s);
    if (mic) mic.onclick = () => escuchar(mic, (txt) => { const ar = buscarAnimalDicho(txt); if (ar) return hojaVida(ar); const t = txt.replace(/\D+/g, " ").trim().split(" ")[0] || txt; $("#bTxt", s).value = t; pintar(t); });
    setTimeout(() => { if (!SR) $("#bTxt", s).focus(); }, 50);
  });
}

/* listado en PDF para la visita del veterinario */
let jspdfLib = null;
function cargarJsPDF() {
  if (jspdfLib) return Promise.resolve(jspdfLib);
  const sc = (src) => new Promise((res, rej) => { const x = document.createElement("script"); x.src = src; x.onload = res; x.onerror = () => rej(new Error("No se pudo preparar el PDF")); document.head.appendChild(x); });
  return sc("vendor/jspdf.umd.min.js").then(() => sc("vendor/jspdf.plugin.autotable.min.js")).then(() => (jspdfLib = window.jspdf));
}
function filasListado(soloPalpar) {
  const h = hoy();
  return porPalpar().filter((x) => !soloPalpar || x.prio <= 2 || (!x.c.prenada && x.an.estado === "lactancia" && x.c.ultParto && diff(h, x.c.ultParto) >= ESPERA)).map(({ an, c }) => {
    const servPost = c.ultServ && (!c.ultParto || c.ultServ.fecha > c.ultParto) ? c.ultServ : null;
    const diag = evDe(an.arete).filter((e) => ["prenez", "vacia"].includes(e.tipo) && (!c.ultParto || e.fecha >= c.ultParto)).pop();
    return {
      an, c,
      estado: ESTADOS[an.estado] || an.estado,
      del: an.estado === "lactancia" && c.ultParto ? diff(h, c.ultParto) : null,
      servicio: servPost ? fmt(servPost.fecha) : "",
      toro: servPost ? nombreServicio(servPost) : "",
      dServ: servPost ? diff(h, servPost.fecha) : null,
      nServ: c.nServ || 0,
      diag: diag ? `${diag.tipo === "vacia" ? "Vacía" : "Cargada" + (diag.meses ? " " + diag.meses + " m" : "")} · ${fmt(diag.fecha)}` : "",
    };
  });
}
function formListadoPalpa() {
  const nTodas = filasListado(false).length, nPal = filasListado(true).length;
  if (!nTodas) return toast("No hay vacas ni novillas en el hato");
  sheet(cab("Listado para el veterinario") + `<p class="small muted">Un PDF con cada vaca y novilla: días en leche, último servicio y toro, días desde el servicio y último diagnóstico. Trae una columna en blanco para anotar el resultado de la palpación.</p>
    <div class="opciones"><button type="button" class="chipbtn" data-q="1" aria-pressed="true">Las que toca revisar · ${nPal}</button><button type="button" class="chipbtn" data-q="0" aria-pressed="false">Todas · ${nTodas}</button></div>
    <p class="small muted">"Las que toca revisar": servidas sin confirmar y vacas en ordeño sin preñez confirmada que ya pasaron ${ESPERA} días de parida.</p>
    <button class="btn" type="button" id="lpG">Generar PDF</button><div id="lpOut" class="stack"></div>`, (s) => {
    let solo = true;
    $$("[data-q]", s).forEach((b) => (b.onclick = () => { solo = b.dataset.q === "1"; $$("[data-q]", s).forEach((y) => y.setAttribute("aria-pressed", y === b)); }));
    $("#lpG", s).onclick = async () => {
      try {
        const blob = await pdfListado(solo), nombre = `Palpacion ${cfg().nombre || "finca"} ${hoy()}.pdf`;
        const file = new File([blob], nombre, { type: "application/pdf" });
        const puede = navigator.canShare && navigator.canShare({ files: [file] });
        $("#lpOut", s).innerHTML = `${puede ? `<button class="btn" type="button" id="lpSh">Enviar por WhatsApp</button>` : ""}<button class="btn ghost" type="button" id="lpDl">Descargar el PDF</button>`;
        const sh = $("#lpSh", s); if (sh) sh.onclick = () => navigator.share({ files: [file], title: nombre }).catch(() => {});
        $("#lpDl", s).onclick = () => descargar(nombre, blob);
      } catch (e) { toast(e.message || "No se pudo generar el PDF"); }
    };
  });
}
async function pdfListado(solo) {
  const { jsPDF } = await cargarJsPDF();
  const filas = filasListado(solo), doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const titulo = `Listado para palpación · ${cfg().nombre || "Finca"}${hatoValido() ? " · " + (nombreHato(hatoSel) || "") : ""}`;
  doc.setFontSize(14); doc.text(titulo, 12, 13);
  doc.setFontSize(9); doc.setTextColor(90);
  const nL = filas.filter((f) => f.an.estado === "lactancia").length, nS = filas.filter((f) => f.dServ != null && !f.c.prenada).length;
  doc.text(`Fecha: ${new Date().toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric" })}  ·  ${filas.length} animales  ·  ${nL} en ordeño  ·  ${nS} servidas sin confirmar  ·  Días en leche y días de servicio contados a hoy`, 12, 19);
  doc.autoTable({
    startY: 23, margin: { left: 10, right: 10 },
    head: [["#", "Número", "Nombre", "Estado", "Partos", "Último parto", "Días en leche", "Último servicio", "Toro / IA", "Días de servicio", "N.º serv.", "Último diagnóstico", "Resultado hoy"]],
    body: filas.map((f, i) => [i + 1, f.an.arete, f.an.nombre && f.an.nombre !== f.an.arete ? f.an.nombre : "", f.estado, f.c.nPartos || "", f.c.ultParto ? fmt(f.c.ultParto) : "", f.del ?? "", f.servicio, f.toro, f.dServ ?? "", f.nServ || "", f.diag, ""]),
    styles: { fontSize: 8, cellPadding: 1.6, valign: "middle" },
    headStyles: { fillColor: [31, 107, 69], textColor: 255, fontSize: 7.5 },
    alternateRowStyles: { fillColor: [244, 247, 244] },
    columnStyles: { 0: { cellWidth: 7, halign: "right" }, 4: { halign: "center" }, 6: { halign: "center", fontStyle: "bold" }, 9: { halign: "center", fontStyle: "bold" }, 10: { halign: "center" }, 12: { cellWidth: 38 } },
    didDrawPage: (d) => { doc.setFontSize(7); doc.setTextColor(130); doc.text(`Hato Claro · página ${doc.internal.getNumberOfPages()}`, 10, doc.internal.pageSize.getHeight() - 5); },
  });
  return doc.output("blob");
}

/* palpación por lotes */
function porPalpar() {
  const h = hoy();
  return hembras().filter(enSel).map((an) => {
    const c = ciclo(an), est = estadoRepro(an, c);
    const ds = c.ultServ && (!c.ultParto || c.ultServ.fecha > c.ultParto) ? diff(h, c.ultServ.fecha) : null;
    let prio = 3;
    if (c.prenada) prio = 4;
    else if (ds != null && /sin palpar/.test(est)) prio = ds >= 35 ? 1 : 2;
    const motivo = c.prenada ? `${est}${c.fpp ? " · pare " + fmt(c.fpp) : ""}` : ds != null && /sin palpar/.test(est) ? `Servida hace ${ds} días${c.ultServ.toro ? " · toro " + c.ultServ.toro : c.ultServ.metodo === "ia" ? " · inseminada" : ""}${ds < 35 ? " (aún es pronto)" : ""}` : est + (c.ultParto && !c.prenada ? ` · ${diff(h, c.ultParto)} días en leche` : "");
    return { an, c, prio, motivo };
  }).sort((a, b) => a.prio - b.prio || porArete(a.an, b.an));
}
const conteoPalpa = (c, v) => [c ? `${c} ${c === 1 ? "cargada" : "cargadas"}` : "", v ? `${v} ${v === 1 ? "vacía" : "vacías"}` : ""].filter(Boolean).join(", ");
function formPalpacion() {
  const lista = porPalpar();
  if (!lista.length) return sheet(cab("Palpación") + `<p class="muted">No hay vacas ni novillas en el hato.</p>`);
  const res = {}; let todas = !lista.some((x) => x.prio === 1), filtro = "";
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const pend = lista.filter((x) => x.prio === 1).length;
  sheet(cab("Palpación") + `
    <p class="small muted">${pend ? `<b>${pend} ${pend === 1 ? "vaca pendiente" : "vacas pendientes"}</b> por palpar (servidas hace 35 días o más). ` : ""}Toque Cargada o Vacía en cada una, o díctelo: <i>"la 104 cargada de dos meses, la 105 vacía"</i>.</p>
    <div class="grid2"><label class="f">Fecha<input type="date" id="pFecha" value="${hoy()}" max="${hoy()}"></label><label class="f">Quién palpó (opcional)<input id="pQuien" placeholder="Ej. Dr. Pérez" autocomplete="off"></label></div>
    ${SR ? `<button class="btn ghost block" type="button" id="pVoz">🎙 Dictar resultados</button>` : ""}
    <button class="btn ghost block" type="button" id="pPDF">📄 Listado para el veterinario (PDF)</button>
    <div class="row" style="gap:8px"><input type="search" id="pBusca" placeholder="Buscar vaca" style="flex:1" autocomplete="off" aria-label="Buscar vaca"><button class="chipbtn" type="button" id="pTodas" aria-pressed="${todas}">Todas</button></div>
    <div id="pLista" class="stack"></div>
    <div style="position:sticky;bottom:-1px;background:var(--surface);padding:10px 0 4px"><button class="btn block" type="button" id="pGuardar" disabled>Marque las vacas palpadas</button></div>`, (s) => {
    const pintar = () => {
      const t = sinTildes(filtro.toLowerCase().trim());
      const vis = lista.filter((x) => (t ? sinTildes(x.an.arete.toLowerCase()).includes(t) || sinTildes((x.an.nombre || "").toLowerCase()).includes(t) : todas || x.prio <= 2 || res[x.an.arete]));
      $("#pLista", s).innerHTML = vis.length ? vis.map(({ an, motivo, prio }) => { const r = res[an.arete] || {}; return `<div class="panel" style="padding:10px 12px;gap:8px;${r.r ? "border-color:var(--brand)" : ""}" data-pa="${esc(an.arete)}">
        <div class="row spread" style="gap:8px;align-items:flex-start"><div><span class="tag">${esc(an.arete)}</span> <b>${esc(an.nombre || "")}</b><br><span class="small" style="color:var(${prio === 1 ? "--fg" : "--muted"})">${esc(motivo)}</span></div>
          <div class="row" style="gap:6px;flex-wrap:nowrap"><button type="button" class="chipbtn" data-pr="prenez" aria-pressed="${r.r === "prenez"}">Cargada</button><button type="button" class="chipbtn" data-pr="vacia" aria-pressed="${r.r === "vacia"}">Vacía</button></div></div>
        ${r.r === "prenez" ? `<div class="opciones" style="align-items:center"><span class="small muted">Meses:</span>${[1, 2, 3, 4, 5, 6, 7, 8].map((m) => `<button type="button" class="chipbtn mini" data-pm="${m}" aria-pressed="${r.meses === m}">${m}</button>`).join("")}</div>` : ""}
      </div>`; }).join("") : `<div class="empty">${t ? "Ninguna vaca coincide." : "No hay vacas pendientes por palpar. Toque <b>Todas</b> para ver el hato completo."}</div>`;
      const n = Object.keys(res).length, nc = Object.values(res).filter((x) => x.r === "prenez").length;
      const g = $("#pGuardar", s); g.disabled = !n; g.textContent = n ? `Guardar ${n} ${n === 1 ? "palpación" : "palpaciones"} · ${conteoPalpa(nc, n - nc)}` : "Marque las vacas palpadas";
    };
    $("#pLista", s).onclick = (ev) => {
      const fila = ev.target.closest("[data-pa]"); if (!fila) return; const ar = fila.dataset.pa;
      const br = ev.target.closest("[data-pr]"), bm = ev.target.closest("[data-pm]");
      if (br) { const cur = res[ar]; if (cur && cur.r === br.dataset.pr) delete res[ar]; else res[ar] = { r: br.dataset.pr, meses: cur && br.dataset.pr === "prenez" ? cur.meses : null }; pintar(); }
      else if (bm && res[ar]) { const m = Number(bm.dataset.pm); res[ar].meses = res[ar].meses === m ? null : m; pintar(); }
    };
    $("#pBusca", s).oninput = (e) => { filtro = e.target.value; pintar(); };
    $("#pTodas", s).onclick = (e) => { todas = !todas; e.currentTarget.setAttribute("aria-pressed", todas); pintar(); };
    $("#pPDF", s).onclick = formListadoPalpa;
    const voz = $("#pVoz", s);
    if (voz) voz.onclick = () => escuchar(voz, (txt) => {
      const acc = parseVoz(txt).filter((a) => (a.tipo === "prenez" || a.tipo === "vacia") && !a.dudoso);
      let n = 0; acc.forEach((a) => a.animales.forEach((ar) => { if (lista.some((x) => x.an.arete === ar)) { res[ar] = { r: a.tipo, meses: a.tipo === "prenez" ? a.meses || null : null }; n++; } }));
      toast(n ? `${n} ${n === 1 ? "vaca marcada" : "vacas marcadas"}` : `No entendí: "${txt}"`); pintar();
    }, { continuo: true });
    $("#pGuardar", s).onclick = () => {
      const fecha = $("#pFecha", s).value || hoy(), quien = $("#pQuien", s).value.trim();
      const items = Object.entries(res), nc = items.filter(([, x]) => x.r === "prenez").length;
      guardarYcerrar(async () => { for (const [ar, x] of items) await save("eventos", { id: uid(), arete: ar, tipo: x.r, fecha, nota: "", ...(x.meses ? { meses: x.meses } : {}), ...(quien ? { quien } : {}) }); },
        `${items.length} ${items.length === 1 ? "palpación guardada" : "palpaciones guardadas"}: ${conteoPalpa(nc, items.length - nc)}`);
    };
    pintar();
  });
}

/* registros: todo lo que se ha hecho */
let filtroReg = "", buscaReg = "", diasReg = 30;
const grupoEv = (t) => (["servicio", "prenez", "vacia", "celo", "parto", "secado"].includes(t) ? "repro" : ["tratamiento", "vacuna", "salud", "obs"].includes(t) ? "salud" : "otros");
function vRegistros(el) {
  const GR = [["", "Todos"], ["repro", "Reproducción"], ["salud", "Salud"], ["otros", "Pesos y otros"]];
  const PER = [[7, "7 días"], [30, "30 días"], [90, "3 meses"], [0, "Todo"]];
  el.innerHTML = `
    <div class="row spread"><h2>Registros</h2><button class="btn sm" type="button" id="rPalpa">Palpación</button></div>
    <input type="search" id="rBusca" placeholder="Buscar por número o nombre" value="${esc(buscaReg)}" autocomplete="off" aria-label="Buscar registros de un animal">
    <div class="chips">${GR.map(([k, v]) => `<button class="chipbtn" type="button" data-rg="${k}" aria-pressed="${filtroReg === k}">${v}</button>`).join("")}</div>
    <div class="chips">${PER.map(([k, v]) => `<button class="chipbtn" type="button" data-rp="${k}" aria-pressed="${diasReg === k}">${v}</button>`).join("")}</div>
    <div id="rLista" class="stack"></div>`;
  const pintar = () => {
    const desde = diasReg ? add(hoy(), -diasReg) : "0000", t = sinTildes(buscaReg.trim().toLowerCase());
    const nom = new Map(S.animales.map((a) => [a.arete, a]));
    const evs = S.eventos.filter((e) => e.fecha >= desde && (!hatoValido() || (nom.get(e.arete) && enSel(nom.get(e.arete)))) && (!filtroReg || grupoEv(e.tipo) === filtroReg) && (!t || sinTildes(String(e.arete).toLowerCase()).includes(t) || sinTildes(((nom.get(e.arete) || {}).nombre || "").toLowerCase()).includes(t)))
      .sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0));
    const est = new Map(), estado = (ar) => { if (!est.has(ar)) { const a = nom.get(ar); est.set(ar, a ? chips(a, ciclo(a)) : '<span class="chip">Ya no está</span>'); } return est.get(ar); };
    const MAX = 200, dias = []; let ult = null;
    evs.slice(0, MAX).forEach((e) => { if (e.fecha !== ult) { dias.push({ f: e.fecha, l: [] }); ult = e.fecha; } dias[dias.length - 1].l.push(e); });
    const titulo = (f) => { const d = diff(hoy(), f); return d === 0 ? "Hoy" : d === 1 ? "Ayer" : fmt(f); };
    $("#rLista", el).innerHTML = `<span class="small muted">${evs.length} ${evs.length === 1 ? "registro" : "registros"}${diasReg ? " en los últimos " + PER.find((p) => p[0] === diasReg)[1] : ""}${evs.length > MAX ? ` · se muestran los ${MAX} más recientes` : ""}</span>` +
      (dias.length ? dias.map((g) => `<div class="stack" style="gap:6px"><span class="eyebrow">${titulo(g.f)}</span>${g.l.map((e) => { const a = nom.get(e.arete), d = detalleEv(e); return `<button class="card" type="button" data-a="${esc(e.arete)}" style="gap:4px;padding:10px 12px">
        <div class="row spread" style="gap:8px"><div class="row" style="gap:8px"><span class="tag">${esc(e.arete)}</span><b>${esc((a && a.nombre) || "")}</b></div><span class="small muted">${fmt(e.fecha)}</span></div>
        <div><b>${esc(etiquetaEvento(e))}</b>${d ? ` <span class="small muted">· ${esc(d)}</span>` : ""}</div>
        <div class="small">${estado(e.arete)}</div></button>`; }).join("")}</div>`).join("")
        : `<div class="empty">No hay registros${t ? " de ese animal" : ""} en este periodo.</div>`);
    $$("#rLista [data-a]", el).forEach((b) => (b.onclick = () => hojaVida(b.dataset.a)));
  };
  $("#rBusca", el).oninput = (e) => { buscaReg = e.target.value; pintar(); };
  $$("[data-rg]", el).forEach((b) => (b.onclick = () => { filtroReg = b.dataset.rg; vRegistros(el); }));
  $$("[data-rp]", el).forEach((b) => (b.onclick = () => { diasReg = Number(b.dataset.rp); vRegistros(el); }));
  $("#rPalpa", el).onclick = formPalpacion;
  pintar();
}
/* ---------- levante de terneras ---------- */
const cfgLevante = () => ({ metaGdp: 600, pesoServicio: 350, ...(S.config.find((c) => c.id === "levante") || {}), id: "levante" });
const esLevante = (a) => a.sexo !== "M" && ["ternera", "novilla"].includes(a.estado) && !esCarne(a);
const edadMeses = (a) => (a.nacimiento ? diff(hoy(), a.nacimiento) / 30.4 : null);
let modoPeso = null;
function vPeso(el) {
  if (!modoPeso) modoPeso = S.animales.some(esLevante) || !S.animales.some(esCarne) ? "levante" : "ceba";
  el.innerHTML = `<div class="chips"><button class="chipbtn" type="button" data-mp="levante" aria-pressed="${modoPeso === "levante"}">Terneras y novillas</button><button class="chipbtn" type="button" data-mp="ceba" aria-pressed="${modoPeso === "ceba"}">Levante y ceba</button></div><div id="pesoCont" class="vista"></div>`;
  $$("[data-mp]", el).forEach((b) => (b.onclick = () => { modoPeso = b.dataset.mp; vPeso(el); }));
  const c = $("#pesoCont", el);
  return modoPeso === "levante" ? vLevante(c) : vCarne(c);
}
function vLevante(el) {
  const c = cfgLevante(), lote = S.animales.filter((a) => esLevante(a) && enSel(a)).sort(porArete);
  const filas = lote.map((an) => ({ an, g: gananciaAnimal(an, c.pesoServicio), m: edadMeses(an), serv: S.eventos.some((e) => e.arete === an.arete && e.tipo === "servicio") }));
  const con = filas.filter((f) => f.g.ritmo != null), prom = con.length ? avg(con.map((f) => f.g.ritmo)) : null;
  const bajo = con.filter((f) => f.g.gdp != null && f.g.gdp < c.metaGdp * 0.8).length;
  const listas = filas.filter((f) => f.g.listo && !f.serv).length;
  el.innerHTML = `
    <div class="row spread"><h2>Terneras y novillas · ${lote.length}</h2><button class="btn sm" id="lvPesar" type="button" ${lote.length ? "" : "disabled"}>Pesar</button></div>
    ${lote.length ? `<div class="kpis">
      <div class="kpi"><span class="eyebrow">Ganancia diaria</span><b style="color:var(${prom == null ? "--fg" : prom >= c.metaGdp ? "--ok" : prom >= c.metaGdp * 0.8 ? "--fg" : "--bad"})">${prom != null ? nf(prom) + " g" : "–"}</b><span class="small muted">meta ${nf(c.metaGdp)} g/día</span></div>
      <div class="kpi"><span class="eyebrow">Por debajo de la meta</span><b>${bajo}</b><span class="small muted">${con.length} de ${lote.length} con 2 pesajes</span></div>
      <div class="kpi"><span class="eyebrow">Listas para servir</span><b>${listas}</b><span class="small muted">desde ${nf(c.pesoServicio)} kg</span></div>
      <div class="kpi"><span class="eyebrow">Sin pesar</span><b>${filas.filter((f) => f.g.sinPesar).length}</b><span class="small muted">${filas.filter((f) => f.g.viejo).length ? filas.filter((f) => f.g.viejo).length + " hace más de 45 días" : "&nbsp;"}</span></div>
    </div>
    <div class="panel stack"><div class="row spread"><h3>Por animal</h3><button class="btn ghost sm" id="lvMeta" type="button">Metas</button></div>
      <div class="tablewrap"><table><tr><th>Animal</th><th class="r">Último peso</th><th class="r">Gana/día</th><th>Lista para servir</th></tr>
      ${filas.map(({ an, g, m, serv }) => `<tr data-a="${esc(an.arete)}" style="cursor:pointer"><td><span class="tag">${esc(an.arete)}</span> ${esc(an.nombre || "")}<br><span class="small muted">${m != null ? edadTxt(an.nacimiento) : "edad sin dato"} · ${esc(ESTADOS[an.estado])}</span></td>
        <td class="r">${g.ult ? nf(g.ult.kg) + " kg<br><span class='small muted'>" + fmt(g.ult.fecha) + "</span>" : "<span class='muted'>sin pesar</span>"}</td>
        <td class="r" style="color:var(${g.gdp == null ? "--fg" : g.gdp >= c.metaGdp ? "--ok" : g.gdp >= c.metaGdp * 0.8 ? "--fg" : "--bad"})">${g.gdp != null ? nf(g.gdp) + " g" : "–"}</td>
        <td>${serv ? '<span class="small muted">Ya servida</span>' : g.listo ? '<span class="chip pren">Ya</span>' : g.fechaSalida ? fmt(g.fechaSalida) : "–"}</td></tr>`).join("")}
      </table></div>
      <p class="small muted">Verde: gana la meta o más. Rojo: menos del 80% de la meta, revise comida, parásitos y salud. "Lista para servir" proyecta con su ritmo hasta ${nf(c.pesoServicio)} kg. Pese cada mes con báscula o cinta.</p>
    </div>` : `<div class="empty">Aquí aparecen las terneras y novillas. Para ver cuánto ganan por día, péselas una vez al mes con báscula o con cinta.</div>`}`;
  const b = $("#lvPesar", el); if (b) b.onclick = () => formPesajeLote(lote, c.metaGdp * 0.8, c.pesoServicio);
  const mt = $("#lvMeta", el); if (mt) mt.onclick = formMetasLevante;
  $$("tr[data-a]", el).forEach((tr) => (tr.onclick = () => detalle(tr.dataset.a)));
}
function formMetasLevante() {
  const c = cfgLevante();
  sheet(cab("Metas de levante") + `<form id="fMl" class="grid2">
    <label class="f">Meta de ganancia diaria (g/día)<input id="mlG" inputmode="numeric" value="${c.metaGdp}"></label>
    <label class="f">Peso para el primer servicio (kg)<input id="mlP" inputmode="numeric" value="${c.pesoServicio}"></label>
    <p class="small muted full">Como referencia, en Holstein se busca servir la novilla con 340 a 380 kg, cerca de los 15 meses, ganando 600 a 800 g por día. En Jersey, con 230 a 260 kg.</p>
    <button class="btn full" type="submit">Guardar</button></form>`, (s) => {
    $("#fMl", s).onsubmit = (ev) => { ev.preventDefault(); guardarYcerrar(() => save("config", { ...c, metaGdp: pint($("#mlG", s).value) || 600, pesoServicio: pint($("#mlP", s).value) || 350 }), "Metas guardadas"); };
  });
}
function alertasLevante() {
  const out = [], c = cfgLevante();
  S.animales.filter((a) => esLevante(a) && enSel(a)).forEach((an) => {
    const g = gananciaAnimal(an, c.pesoServicio), m = edadMeses(an), nom = `<span class="quien">${esc(an.arete)}${an.nombre ? " · " + esc(an.nombre) : ""}</span>`;
    if (g.gdp != null && g.p.length >= 2 && g.gdp < c.metaGdp * 0.8) out.push({ k: "", o: 14, h: `${nom}<span>Gana ${nf(g.gdp)} g por día y la meta es ${nf(c.metaGdp)} g. Revise comida, parásitos y salud.</span>` });
    else if (g.listo && (m == null || m >= 13) && !S.eventos.some((e) => e.arete === an.arete && e.tipo === "servicio")) out.push({ k: "info", o: 13, h: `${nom}<span>Ya tiene unos ${nf(g.pesoHoy)} kg${m != null ? ` y ${Math.floor(m)} meses` : ""}: está lista para el primer servicio.</span>` });
  });
  return out;
}

/* ---------- control lechero y rentabilidad por vaca ---------- */
function formControlLechero() {
  const vacas = S.animales.filter((a) => a.estado === "lactancia").sort(porArete);
  if (!vacas.length) return sheet(cab("Control lechero") + `<p class="muted">No hay vacas en ordeño.</p>`);
  const ult = (ar) => S.eventos.filter((e) => e.arete === ar && e.tipo === "leche" && e.litros).sort((a, b) => (a.fecha < b.fecha ? -1 : 1)).pop();
  sheet(cab("Control lechero") + `<p class="small muted">Litros que dio cada vaca en el día (mañana más tarde). Con hacerlo una vez al mes la app ya sabe cuáles vacas dan más y cuáles le cuestan.</p>
    <label class="f">Fecha<input type="date" id="clF" value="${hoy()}" max="${hoy()}"></label>
    <div class="tablewrap"><table><tr><th>Vaca</th><th class="r">Anterior</th><th class="r">Litros hoy</th></tr>
    ${vacas.map((a) => { const u = ult(a.arete); return `<tr data-a="${esc(a.arete)}"><td><span class="tag">${esc(a.arete)}</span> ${esc(a.nombre || "")}</td><td class="r small">${u ? nf(u.litros, 1) + " L<br>" + fmt(u.fecha) : "–"}</td><td class="r"><input class="lt" inputmode="decimal" style="width:5em;text-align:right" aria-label="Litros de ${esc(a.arete)}"></td></tr>`; }).join("")}
    </table></div>
    <p class="small" id="clTot"></p>
    <button class="btn" type="button" id="clOk">Guardar control</button>`, (s) => {
    const tot = () => { const f = $("#clF", s).value, t = $$("tr[data-a] input", s).reduce((x, i) => x + (pn(i.value) || 0), 0), e = S.entregas.find((x) => x.fecha === f); $("#clTot", s).textContent = t ? `Total: ${nf(t, 1)} L${e && e.litros ? ` · el tanque de ese día: ${nf(e.litros)} L` : ""}` : ""; };
    $$("tr[data-a] input", s).forEach((i) => (i.oninput = tot)); $("#clF", s).onchange = tot;
    $("#clOk", s).onclick = () => {
      const f = $("#clF", s).value, datos = $$("tr[data-a]", s).map((tr) => ({ ar: tr.dataset.a, l: pn($("input", tr).value) })).filter((d) => d.l > 0 && d.l < 90);
      if (!datos.length) return toast("Escriba los litros de al menos una vaca");
      guardarYcerrar(async () => { for (const d of datos) await save("eventos", { id: uid(), arete: d.ar, tipo: "leche", fecha: f, litros: d.l, nota: "" }); }, `Control de ${datos.length} vacas guardado`);
    };
  });
}
function precioLecheActual() {
  const l = [...S.liquidaciones].sort((a, b) => (a.hasta < b.hasta ? 1 : -1))[0];
  return l && l.precioPagado ? l.precioPagado : cfg().precioLitro || null;
}
function litrosVaca(an) {
  const med = S.eventos.filter((e) => e.arete === an.arete && e.tipo === "leche" && e.litros).sort((a, b) => (a.fecha < b.fecha ? -1 : 1));
  const rec = med.filter((e) => diff(hoy(), e.fecha) <= 120);
  if (rec.length) return { l: avg(rec.slice(-3).map((e) => e.litros)), medido: true };
  if (med.length) return { l: med[med.length - 1].litros, medido: true, viejo: true };
  // Litros por día del tanque: suma de 4 semanas dividida por los días (Colanta recoge cada 2 días, no todos los días)
  const ord = S.animales.filter((a) => a.estado === "lactancia"), todas = S.entregas.filter((e) => e.litros && e.fecha <= hoy());
  if (!ord.length || !todas.length) return null;
  const ult = todas.reduce((m, e) => (e.fecha > m ? e.fecha : m), "0000"), pri = todas.reduce((m, e) => (e.fecha < m ? e.fecha : m), "9999");
  if (diff(hoy(), ult) > 45) return null;
  const ents = todas.filter((e) => diff(ult, e.fecha) < 28), dias = Math.max(1, Math.min(28, diff(ult, pri) + 1));
  const peso = (a) => ({ alta: 1.3, media: 1, baja: 0.7 }[a.nivel] || 1), tot = ord.reduce((x, a) => x + peso(a), 0);
  return { l: (ents.reduce((x, e) => x + e.litros, 0) / dias * peso(an)) / tot, medido: false };
}
function diasOrdeno12(an) {
  const ini = add(hoy(), -365), ev = evDe(an.arete).filter((e) => e.tipo === "parto" || e.tipo === "secado");
  const antes = ev.filter((e) => e.fecha < ini).pop();
  let lact = antes ? antes.tipo === "parto" : ev.length ? ev[0].tipo === "secado" : an.estado === "lactancia", desde = ini, dias = 0;
  for (const e of ev.filter((e) => e.fecha >= ini)) {
    if (lact && e.tipo === "secado") { dias += diff(e.fecha, desde); lact = false; }
    else if (!lact && e.tipo === "parto") { lact = true; desde = e.fecha; }
  }
  if (lact) dias += diff(hoy(), desde);
  return Math.max(0, Math.min(365, dias));
}
function costoVacaDia() {
  const adultas = S.animales.filter((a) => ["lactancia", "seca"].includes(a.estado)).length; if (!adultas) return null;
  let g = 0, dias = 0;
  for (let i = 1; i <= 3; i++) { const r = resumenMes(mesMas(hoy().slice(0, 7), -i)); if (r.gastos) { g += r.gastos - r.ventas; dias += 30.4; } }
  if (!dias) { const r = resumenMes(hoy().slice(0, 7)); if (r.gastos) { g = r.gastos - r.ventas; dias = Math.max(1, Number(hoy().slice(8, 10))); } }
  return dias && g > 0 ? g / dias / adultas : null;
}
function rentabilidad() {
  const precio = precioLecheActual(), cd = costoVacaDia(), ini = add(hoy(), -365);
  const vacas = S.animales.filter((a) => ["lactancia", "seca"].includes(a.estado));
  const medidos = vacas.map(litrosVaca).filter(Boolean), promL = medidos.length ? avg(medidos.map((x) => x.l)) : null;
  const filas = vacas.map((an) => {
    const lv = litrosVaca(an) || (promL != null ? { l: promL, medido: false } : null), dias = diasOrdeno12(an);
    const retiro = Math.min(dias, S.eventos.filter((e) => e.arete === an.arete && e.tipo === "tratamiento" && e.retiroDias && e.fecha >= ini).reduce((x, e) => x + e.retiroDias, 0));
    const litros = lv ? lv.l * Math.max(0, dias - retiro) : null;
    const ingreso = litros != null && precio ? litros * precio : null, costo = cd != null ? cd * 365 : null;
    const crias = S.eventos.filter((e) => e.arete === an.arete && e.tipo === "parto" && e.fecha >= ini).length;
    const completo = !!an.partosPrevios || S.eventos.some((e) => e.arete === an.arete && ["parto", "secado"].includes(e.tipo) && e.fecha < ini);
    const ordeno = an.estado === "lactancia", dia = ordeno ? (lv && precio ? lv.l * precio - (cd || 0) : null) : cd != null ? -cd : null;
    return { an, lv, dias, retiro, litros, ingreso, costo, completo, ordeno, dia, margen: completo ? (ingreso != null && costo != null ? ingreso - costo : ingreso) : null, crias };
  }).sort((a, b) => (b.ordeno - a.ordeno) || ((b.dia ?? -1e15) - (a.dia ?? -1e15)));
  const partos12 = S.eventos.filter((e) => e.tipo === "parto" && e.fecha >= ini).length;
  return { precio, cd, filas, partos12, criasPorVaca: vacas.length ? partos12 / vacas.length : null, estimadas: filas.filter((f) => f.lv && !f.lv.medido).length };
}
function panelRentabilidad() {
  const r = rentabilidad(); if (!r.filas.length) return "";
  const conM = r.filas.filter((f) => f.ordeno && f.dia != null), mejor = conM[0], peor = conM[conM.length - 1];
  const nomV = (an) => `${esc(an.arete)}${an.nombre ? " · " + esc(an.nombre) : ""}`;
  return `<div class="panel stack"><div class="row spread"><h3>Rentabilidad por vaca</h3><button class="btn ghost sm" id="pControl" type="button">Control lechero</button></div>
    <p class="small muted">"Le deja al día": litros de la vaca por el precio de su última liquidación${r.precio ? ` (${pesos(r.precio)}/L)` : ""}, menos lo que cuesta en promedio cada vaca${r.cd ? ` (${pesos(r.cd)} al día, según sus gastos)` : ""}. Una vaca seca solo cuesta. "Último año" suma los días que estuvo en ordeño, sin los días de retiro, y menos el costo de todo el año.</p>
    ${!r.precio ? `<div class="alerta"><span class="quien">Falta el precio de la leche</span><span>Cargue una liquidación de Colanta o ponga el precio por litro en Más.</span></div>` : ""}
    ${!r.cd ? `<div class="alerta"><span class="quien">Faltan los gastos</span><span>Registre los gastos del mes (o cargue liquidaciones con compras de Agrocolanta) para restar el costo de cada vaca.</span></div>` : ""}
    <div class="kpis">
      <div class="kpi"><span class="eyebrow">Vaca más rentable</span><b style="font-size:1.05rem">${mejor ? nomV(mejor.an) : "–"}</b><span class="small muted">${mejor ? "le deja " + pesos(mejor.dia) + " al día" : "&nbsp;"}</span></div>
      <div class="kpi"><span class="eyebrow">Menos rentable</span><b style="font-size:1.05rem">${peor && peor !== mejor ? nomV(peor.an) : "–"}</b><span class="small muted">${peor && peor !== mejor ? (peor.dia < 0 ? "le cuesta " + pesos(-peor.dia) : "le deja " + pesos(peor.dia)) + " al día" : "&nbsp;"}</span></div>
      <div class="kpi"><span class="eyebrow">Crías al año</span><b>${r.partos12}</b><span class="small muted">${r.criasPorVaca != null ? nf(r.criasPorVaca, 2) + " por vaca" : "&nbsp;"}</span></div>
      <div class="kpi"><span class="eyebrow">Vacas medidas</span><b>${r.filas.length - r.estimadas}<span class="small muted" style="font-weight:400"> de ${r.filas.length}</span></b><span class="small muted">${r.estimadas ? "el resto se estima del tanque" : "con control lechero"}</span></div>
    </div>
    <div class="tablewrap" style="max-height:60vh;overflow-y:auto"><table><tr><th>Vaca</th><th class="r">L/día</th><th class="r">Le deja al día</th><th class="r">Último año</th><th class="r">Crías</th></tr>
    ${r.filas.map((f) => `<tr data-a="${esc(f.an.arete)}" style="cursor:pointer"><td><span class="tag">${esc(f.an.arete)}</span> ${esc(f.an.nombre || "")}</td>
      <td class="r">${f.ordeno ? (f.lv ? nf(f.lv.l, 1) + (f.lv.medido ? "" : "<span class='muted'>*</span>") : "–") : '<span class="small muted">seca</span>'}</td>
      <td class="r" style="color:var(${f.dia == null ? "--fg" : f.dia >= 0 ? "--ok" : "--bad"})"><b>${f.dia != null ? pesos(f.dia) : "–"}</b></td>
      <td class="r">${f.margen != null ? `${pesos(f.margen)}<br><span class="small muted">${f.dias} días ordeño${f.retiro ? ", " + f.retiro + " retiro" : ""}</span>` : '<span class="small muted">falta historia</span>'}</td><td class="r">${f.crias}</td></tr>`).join("")}
    </table></div>
    ${r.estimadas ? `<p class="small muted">* Litros estimados repartiendo el tanque según si la vaca da alta, media o baja producción. Para saber de verdad cuál es la más rentable, haga un control lechero una vez al mes.</p>` : ""}
  </div>`;
}
/* ---------- fotos de los animales ---------- */
const fotoDe = (arete) => S.fotos.find((f) => f.arete === arete) || null;
const ICONO_RES = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6c1 1.5 2.5 2 4 2h8c1.5 0 3-.5 4-2"/><path d="M7 8.5v5.5a5 5 0 0 0 10 0V8.5"/><circle cx="10" cy="12" r=".6" fill="currentColor"/><circle cx="14" cy="12" r=".6" fill="currentColor"/><path d="M10.5 16.5h3"/></svg>`;
function miniFoto(an, tam = 52) {
  const f = fotoDe(an.arete);
  return f ? `<img class="foto-mini" src="${f.mini}" alt="" style="width:${tam}px;height:${tam}px" loading="lazy">` : `<span class="foto-mini vacia" style="width:${tam}px;height:${tam}px">${ICONO_RES}</span>`;
}
async function comprimirImagen(file, lado, calidad) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch (e) { src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); }); }
  const w = src.width, h = src.height, k = Math.min(1, lado / Math.max(w, h));
  const cv = document.createElement("canvas"); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
  cv.getContext("2d").drawImage(src, 0, 0, cv.width, cv.height);
  return cv.toDataURL("image/jpeg", calidad);
}
async function recorteCuadrado(dataUrl, lado) {
  const i = await new Promise((res, rej) => { const x = new Image(); x.onload = () => res(x); x.onerror = rej; x.src = dataUrl; });
  const s = Math.min(i.width, i.height), cv = document.createElement("canvas"); cv.width = cv.height = lado;
  cv.getContext("2d").drawImage(i, (i.width - s) / 2, (i.height - s) / 2, s, s, 0, 0, lado, lado);
  return cv.toDataURL("image/jpeg", 0.72);
}
function pedirFoto(an, alTerminar, camara = true) {
  const inp = document.createElement("input"); inp.type = "file"; inp.accept = "image/*"; if (camara) inp.setAttribute("capture", "environment");
  inp.onchange = async () => {
    const file = inp.files && inp.files[0]; if (!file) return;
    try {
      toast("Guardando foto…");
      const img = await comprimirImagen(file, 900, 0.72), mini = await recorteCuadrado(img, 120);
      await save("fotos", { id: an.id, arete: an.arete, img, mini, fecha: hoy() });
      toast("Foto guardada"); render(); alTerminar && alTerminar();
    } catch (e) { toast("No se pudo leer la foto. Intente con otra."); }
  };
  inp.click();
}
function opcionesFoto(an, alTerminar) {
  const f = fotoDe(an.arete);
  sheet(cab(`Foto de ${esc(an.arete)}${an.nombre ? " · " + esc(an.nombre) : ""}`) + `
    ${f ? `<img src="${f.img}" alt="" style="width:100%;border-radius:12px;max-height:50vh;object-fit:contain;background:var(--line)">` : ""}
    <button class="btn" type="button" id="foCam">📷 Tomar foto</button>
    <button class="btn ghost" type="button" id="foGal">Elegir de la galería</button>
    ${f ? `<button class="btn ghost" type="button" id="foDel">Quitar la foto</button>` : ""}
    <p class="small muted">Tómela de lado, con la vaca completa y buena luz. La app la achica para que no ocupe espacio.</p>`, (s) => {
    $("#foCam", s).onclick = () => pedirFoto(an, alTerminar, true);
    $("#foGal", s).onclick = () => pedirFoto(an, alTerminar, false);
    const d = $("#foDel", s); if (d) d.onclick = function () { confirmar(this, "Toque otra vez para quitarla", async () => { await del("fotos", f.id); toast("Foto quitada"); render(); alTerminar ? alTerminar() : cerrar(); }); };
  });
}
/* ---------- hatos o lotes dentro de la finca ---------- */
const cfgHatos = () => ({ lista: [], ...(S.config.find((c) => c.id === "hatos") || {}), id: "hatos" });
const hatosLista = () => cfgHatos().lista || [];
let hatoSel = (() => { try { return localStorage.getItem("hc-hato") || ""; } catch (e) { return ""; } })();
const lugarDe = (a) => a.lugar || a.hato || "";
const nombreHato = (id) => (hatosLista().find((h) => h.id === id) || {}).nombre || "";
const hatoValido = () => hatoSel && hatosLista().some((h) => h.id === hatoSel);
const enSel = (a) => !hatoValido() || lugarDe(a) === hatoSel;
const fueraDeSel = (a) => hatoValido() && a.hato === hatoSel && a.lugar && a.lugar !== hatoSel && a.estado !== "vendida";
function elegirHato(id) { hatoSel = id; try { localStorage.setItem("hc-hato", id); } catch (e) {} filtroHato = ""; render(); }
function barraHatos() {
  const L = hatosLista(); if (!L.length) return "";
  const cuenta = (id) => S.animales.filter((a) => a.estado !== "vendida" && lugarDe(a) === id).length;
  return `<div class="chips barra-hatos"><button class="chipbtn" type="button" data-hs="" aria-pressed="${!hatoValido()}">Toda la finca</button>${L.map((h) => `<button class="chipbtn" type="button" data-hs="${esc(h.id)}" aria-pressed="${hatoSel === h.id}">${esc(h.nombre)} · ${cuenta(h.id)}</button>`).join("")}<button class="chipbtn" type="button" data-hcfg aria-label="Organizar hatos">⚙</button></div>`;
}
function enlazarBarraHatos(el) {
  $$("[data-hs]", el).forEach((b) => (b.onclick = () => elegirHato(b.dataset.hs)));
  const c = $("[data-hcfg]", el); if (c) c.onclick = formHatos;
}
function formHatos() {
  const L = hatosLista().map((h) => ({ ...h }));
  const pintar = (s) => {
    $("#hxLista", s).innerHTML = L.length ? L.map((h, i) => `<div class="row" style="gap:8px;flex-wrap:nowrap"><input value="${esc(h.nombre)}" data-hn="${i}" style="flex:1" aria-label="Nombre del hato"><span class="small muted" style="white-space:nowrap">${S.animales.filter((a) => a.estado !== "vendida" && (a.hato === h.id || a.lugar === h.id)).length} animales</span><button class="btn ghost sm" type="button" data-hx="${i}">Quitar</button></div>`).join("") : `<p class="small muted">Todavía no hay hatos. Si toda la finca es un solo hato, no hace falta crear ninguno.</p>`;
    $$("[data-hn]", s).forEach((i) => (i.oninput = () => (L[i.dataset.hn].nombre = i.value)));
    $$("[data-hx]", s).forEach((b) => (b.onclick = () => { L.splice(Number(b.dataset.hx), 1); pintar(s); }));
  };
  sheet(cab("Hatos o lotes") + `<p class="small muted">Sirven para separar grupos de la misma finca: por ejemplo Hato 1, Hato 2, Secas, Toros de engorde. Cada animal pertenece a un hato y puede estar temporalmente en otro (una vaca del Hato 1 que está con las secas).</p>
    <div id="hxLista" class="stack"></div>
    <div class="row" style="gap:8px;flex-wrap:nowrap"><input id="hxNuevo" placeholder="Ej. Hato 2, Secas, Toros de engorde" style="flex:1" autocomplete="off"><button class="btn ghost" type="button" id="hxAdd">Agregar</button></div>
    <button class="btn" type="button" id="hxOk">Guardar</button>
    ${hatosLista().length ? `<button class="btn ghost" type="button" id="hxMover">Asignar o mover animales</button>` : ""}`, (s) => {
    pintar(s);
    $("#hxAdd", s).onclick = () => { const n = $("#hxNuevo", s).value.trim(); if (!n) return; L.push({ id: "h" + uid(), nombre: n }); $("#hxNuevo", s).value = ""; pintar(s); };
    $("#hxOk", s).onclick = async () => {
      const lista = L.map((h) => ({ id: h.id, nombre: h.nombre.trim() || "Sin nombre" })), ids = new Set(lista.map((h) => h.id));
      const nueva = hatosLista().length === 0 && lista.length > 0;
      await guardarYcerrar(async () => {
        await save("config", { ...cfgHatos(), lista });
        for (const a of S.animales.filter((x) => (x.hato && !ids.has(x.hato)) || (x.lugar && !ids.has(x.lugar)))) { const n = { ...a }; if (!ids.has(n.hato)) delete n.hato; if (!ids.has(n.lugar)) delete n.lugar; await save("animales", n); }
      }, "Hatos guardados");
      if (nueva) formMover({ nuevo: true });
    };
    const mv = $("#hxMover", s); if (mv) mv.onclick = () => formMover();
  });
}
function formMover(pre = {}) {
  const L = hatosLista(); if (!L.length) return formHatos();
  const lista = S.animales.filter((a) => a.estado !== "vendida").sort(porArete);
  const selA = selectorAnimales(lista, { multi: true, atajos: true, sel: pre.animales || [] });
  sheet(cab(pre.nuevo ? "¿Qué animales van en cada hato?" : "Mover animales") + `
    ${pre.nuevo ? `<p class="small muted">Elija los animales y el hato al que pertenecen. Repita para cada hato.</p>` : ""}
    <form id="fMv" class="stack">
      <div><span class="small muted" style="font-weight:700">Animales (puede elegir varios)</span>${selA.html}</div>
      <label class="f">Para dónde van<select id="mvA">${L.map((h) => `<option value="${esc(h.id)}"${hatoSel === h.id ? " selected" : ""}>${esc(h.nombre)}</option>`).join("")}<option value="__casa">De vuelta a su propio hato</option></select></label>
      <div class="opciones"><button type="button" class="chipbtn" data-mt="temp" aria-pressed="${!pre.nuevo}">Solo por un tiempo (siguen siendo de su hato)</button><button type="button" class="chipbtn" data-mt="perm" aria-pressed="${!!pre.nuevo}">Ahora pertenecen a ese hato</button></div>
      <label class="f">Fecha<input type="date" id="mvF" value="${hoy()}" max="${hoy()}"></label>
      <label class="f">Nota (opcional)<input id="mvN" placeholder="Ej. se secaron, pasan al lote de secas"></label>
      <button class="btn" type="submit">Mover</button>
    </form>`, (s) => {
    selA.init(s);
    let modo = pre.nuevo ? "perm" : "temp";
    $$("[data-mt]", s).forEach((b) => (b.onclick = () => { modo = b.dataset.mt; $$("[data-mt]", s).forEach((x) => x.setAttribute("aria-pressed", x === b)); }));
    $("#fMv", s).onsubmit = (ev) => { ev.preventDefault();
      const aretes = selA.get(); if (!aretes.length) return toast("Elija al menos un animal");
      const dest = $("#mvA", s).value, f = $("#mvF", s).value || hoy(), nota = $("#mvN", s).value.trim();
      guardarYcerrar(async () => {
        for (const ar of aretes) {
          const a = S.animales.find((x) => x.arete === ar); if (!a) continue;
          const de = lugarDe(a), n = { ...a };
          if (dest === "__casa") delete n.lugar;
          else if (modo === "perm" || !n.hato) { n.hato = dest; delete n.lugar; }
          else n.lugar = dest === n.hato ? undefined : dest;
          if (n.lugar === undefined) delete n.lugar;
          const a2 = lugarDe(n); if (a2 === de && n.hato === a.hato) continue;
          await save("animales", n);
          await save("eventos", { id: uid(), arete: ar, tipo: "movimiento", fecha: f, de: de || null, a: a2 || null, nota });
        }
      }, `${aretes.length} ${aretes.length === 1 ? "animal movido" : "animales movidos"}`);
    };
  });
}
const textoHato = (a) => { if (!hatosLista().length) return ""; const h = nombreHato(a.hato), l = a.lugar && a.lugar !== a.hato ? nombreHato(a.lugar) : ""; return h ? h + (l ? ` (ahora en ${l})` : "") : l || "Sin hato"; };

/* ---------- novedades: lo que registraron otros ---------- */
function claveVisto() { return "hc-visto-" + (nubeCfg().fincaId || "local"); }
function novedades() {
  if (!nubeActiva()) return [];
  let visto = null; try { visto = localStorage.getItem(claveVisto()); } catch (e) {}
  if (!visto) { try { localStorage.setItem(claveVisto(), new Date().toISOString()); } catch (e) {} return []; }
  const yo = quienSoy();
  return S.eventos.filter((e) => e.creado && e.por && e.por !== yo && e.creado > visto).sort((a, b) => (a.creado < b.creado ? 1 : -1));
}
function panelNovedades() {
  const nv = novedades(); if (!nv.length) return "";
  const nom = (ar) => { const a = S.animales.find((x) => x.arete === ar); return `${esc(ar)}${a && a.nombre ? " · " + esc(a.nombre) : ""}`; };
  return `<div class="panel stack" style="border-color:var(--brand)"><div class="row spread"><h3>Novedades · ${nv.length}</h3><button class="btn ghost sm" type="button" id="nvOk">Entendido</button></div>
    <div class="timeline">${nv.slice(0, 8).map((e) => `<div><b>${nom(e.arete)}</b> · ${esc(etiquetaEvento(e))}${detalleEv(e) ? `<br><span class="small muted">${esc(detalleEv(e))}</span>` : ""}</div>`).join("")}</div>
    ${nv.length > 8 ? `<button class="btn ghost sm" type="button" id="nvMas">Ver las ${nv.length} en Registros</button>` : ""}</div>`;
}
function enlazarNovedades(el) {
  const ok = $("#nvOk", el); if (ok) ok.onclick = () => { try { localStorage.setItem(claveVisto(), new Date().toISOString()); } catch (e) {} render(); };
  const m = $("#nvMas", el); if (m) m.onclick = () => { subHato = "registros"; setVista("hato"); };
}

/* ---------- cambiar de finca o agregar otra ---------- */
async function cambiarFinca() {
  if (navigator.onLine === false) return toast("Necesita señal para cambiar de finca");
  toast("Guardando lo pendiente en la nube…");
  await sincronizar({ silencioso: false });
  if ((await leerCola()).length) return toast("Hay registros sin enviar. Intente cuando tenga buena señal.");
  let fincas = []; try { fincas = await (await remoto()).misFincas(); } catch (e) { return toast("No se pudo consultar: " + e.message); }
  const n = nubeCfg(), otras = fincas.filter((f) => f.id !== n.fincaId);
  sheet(cab("Cambiar de finca") + `<p class="small muted">Todo lo de "${esc(n.fincaNombre)}" ya está guardado en la nube. Al cambiar, este celular muestra la otra finca, y puede volver cuando quiera.</p>
    ${otras.length ? `<div class="stack"><span class="eyebrow">Sus otras fincas</span>${otras.map((f, i) => `<button class="card" type="button" data-cf="${i}"><b>${esc(f.nombre)}</b><span class="small muted">${esc(ROLES[f.rol] || f.rol)}</span></button>`).join("")}</div>` : ""}
    <div class="panel stack"><span class="eyebrow">Agregar otra finca</span>
      <label class="f">Nombre de la finca nueva<input id="cfNom" placeholder="Ej. La Esperanza" autocomplete="off"></label>
      <button class="btn ghost" type="button" id="cfNueva">Crear finca nueva</button></div>`, (s) => {
    $$("[data-cf]", s).forEach((b) => (b.onclick = () => { const f = otras[b.dataset.cf]; hatoSel = ""; guardarYcerrar(() => conectarFinca(f, "bajar"), `Ahora está en ${f.nombre}`); }));
    $("#cfNueva", s).onclick = async () => {
      const nom = $("#cfNom", s).value.trim(); if (!nom) return toast("Escriba el nombre de la finca");
      try {
        const id = await (await remoto()).crearFinca(nom); hatoSel = "";
        guardarYcerrar(async () => { await vaciarTodo(CONFIG_LOCAL); await save("config", { ...cfg(), nombre: nom }); await conectarFinca({ id, nombre: nom, rol: "dueno" }, "subir"); }, `Finca "${nom}" creada`);
      } catch (e) { toast("No se pudo crear: " + e.message); }
    };
  });
}

async function buscarActualizacion() {
  if (navigator.onLine === false) return toast("Necesita señal para buscar la actualización");
  try {
    toast("Buscando…");
    const reg = await navigator.serviceWorker.getRegistration(); if (!reg) return toast("No se pudo revisar en este celular");
    await reg.update();
    for (let i = 0; i < 40 && reg.installing; i++) await new Promise((r) => setTimeout(r, 250)); // esperar a que termine de bajar
    if (reg.waiting) { toast("Instalando la versión nueva…"); reg.waiting.postMessage("ACTUALIZAR"); setTimeout(() => location.reload(), 3000); }
    else toast(`Ya tiene la última versión (${APP_VERSION})`);
  } catch (e) { toast("No se pudo revisar: " + (e.message || e)); }
}

/* ---------- gastos repartidos en el tiempo ---------- */
function parteEnMes(g, m) {
  if (!g.hasta || g.hasta <= g.fecha) return enMes(g.fecha, m) ? g.valor : 0;
  const ini = m + "-01", fin = add(mesMas(m, 1) + "-01", -1);
  const total = diff(g.hasta, g.fecha) + 1, desde = g.fecha > ini ? g.fecha : ini, hasta = g.hasta < fin ? g.hasta : fin;
  const dias = diff(hasta, desde) + 1;
  return dias > 0 ? Math.round((g.valor * dias) / total) : 0;
}
/* ---------- exportar y copias ---------- */
function descargar(nombre, blob) {
  const url = URL.createObjectURL(blob); const a = document.createElement("a");
  a.href = url; a.download = nombre; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
}
function exportarExcel() {
  if (!window.XLSX) return toast("No se pudo preparar el Excel. Recargue la app.");
  const wb = XLSX.utils.book_new();
  const hoja = (nombre, filas) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(filas.length ? filas : [{ "Sin datos": "" }]), nombre);
  hoja("Hato", [...S.animales].sort(porArete).map((a) => { const c = ciclo(a); return { "Número": a.arete, "Nombre": a.nombre, "Raza": a.raza, "Sexo": a.sexo === "M" ? "Macho" : "Hembra", "Nacimiento": a.nacimiento, "Estado": ESTADOS[a.estado], "Madre": a.madre, "Producción": a.nivel || "", "Partos": c.nPartos, "Último parto": c.ultParto || "", "Preñada": c.prenada ? "Sí" : "No", "Parto probable": c.fpp || "", "Peso (kg)": pesoAnimal(a).kg, "Peso aproximado": pesoAnimal(a).aprox ? "Sí" : "No", "Valor estimado ($)": (valorAnimal(a) || {}).valor ?? "", "Candidata a descarte": evalDescarte(a) ? "Sí" : "" }; }));
  hoja("Leche", entregasOrden().map((e) => ({ "Fecha": e.fecha, "Mañana (L)": e.am, "Tarde (L)": e.pm, "Total (L)": e.litros, "Nota": e.nota || "" })));
  hoja("Registros", [...S.eventos].sort((a, b) => (a.fecha < b.fecha ? -1 : 1)).map((e) => ({ "Fecha": e.fecha, "Animal": e.arete, "Tipo": e.tipo === "obs" ? "Observación: " + e.obs : TIPOS[e.tipo] || e.tipo, "Producto": e.producto || "", "Retiro hasta": e.retiroHasta || "", "Cría": e.cria || "", "Nota": e.nota || "" })));
  hoja("Calidad", [...S.calidad].sort((a, b) => (a.fecha < b.fecha ? -1 : 1)).map((q) => ({ "Fecha": q.fecha, "Semana": q.semana ?? "", "Sólidos %": q.solidos, "Grasa %": q.grasa, "Proteína %": q.proteina, "Células somáticas": q.ccs, "UFC": q.ufc, "MUN mg/dl": q.mun ?? "" })));
  hoja("Liquidaciones", [...S.liquidaciones].sort((a, b) => (a.hasta < b.hasta ? -1 : 1)).map((l) => ({ "Semana": l.semana, "Desde": l.desde, "Hasta": l.hasta, "Litros": l.litros, "Precio por litro": l.precioLitro, "Flete por litro": l.fleteLitro, "Pagado por litro": l.precioPagado, "Ingreso por leche": l.ingresoLeche, "Deducciones": l.totalDeducciones, "Neto a pagar": l.neto, "Concentrado y sales comprado ($)": ((l.compras || []).find((c) => /CONCENTRADO/i.test(c.grupo)) || {}).valor ?? "" })));
  hoja("Gastos", [...S.gastos].sort((a, b) => (a.fecha < b.fecha ? -1 : 1)).map((g) => ({ "Fecha": g.fecha, "Categoría": g.categoria, "Descripción": g.descripcion || "", "Valor ($)": g.valor, "Potrero": (S.potreros.find((p) => p.id === g.potreroId) || {}).nombre || "" })));
  hoja("Resumen por mes", (() => { const out = []; for (let i = 11; i >= 0; i--) { const r = resumenMes(mesMas(hoy().slice(0, 7), -i)); if (r.litros || r.gastos) out.push({ "Mes": r.m, "Litros": r.litros, "Ingreso leche ($)": Math.round(r.ingreso), "Venta animales ($)": r.ventas, "Gastos ($)": r.gastos, "Costo por litro ($)": r.costoL != null ? Math.round(r.costoL) : "", "Ganancia ($)": Math.round(r.utilidad) }); } return out; })());
  hoja("Ceba", S.animales.filter(esCarne).sort(porArete).map((a) => { const g = gananciaAnimal(a); return { "Número": a.arete, "Nombre": a.nombre || "", "Sexo": a.sexo === "M" ? "Macho" : "Hembra", "Último peso (kg)": g.ult ? g.ult.kg : "", "Fecha": g.ult ? g.ult.fecha : "", "Gana por día (g)": g.gdp != null ? Math.round(g.gdp) : "", "Peso hoy aprox. (kg)": g.pesoHoy != null ? Math.round(g.pesoHoy) : "", "Fecha estimada de venta": g.listo ? "Listo" : g.fechaSalida || "", "Valor ($)": (valorAnimal(a) || {}).valor ?? "" }; }));
  if (puedeVerPlata()) hoja("Rentabilidad por vaca", rentabilidad().filas.map((f) => ({ "Vaca": f.an.arete, "Nombre": f.an.nombre || "", "Litros por día": f.lv ? Math.round(f.lv.l * 10) / 10 : "", "Litros medidos": f.lv ? (f.lv.medido ? "Sí" : "Estimado") : "", "Le deja al día ($)": f.dia != null ? Math.round(f.dia) : "", "Días en ordeño (12 meses)": f.dias, "Días de retiro": f.retiro, "Margen último año ($)": f.margen != null ? Math.round(f.margen) : "Falta historia", "Crías (12 meses)": f.crias })));
  hoja("Control lechero", S.eventos.filter((e) => e.tipo === "leche").sort((a, b) => (a.fecha < b.fecha ? -1 : 1)).map((e) => ({ "Fecha": e.fecha, "Vaca": e.arete, "Litros": e.litros })));
  hoja("Pesajes", S.eventos.filter((e) => e.tipo === "peso").sort((a, b) => (a.fecha < b.fecha ? -1 : 1)).map((e) => ({ "Fecha": e.fecha, "Animal": e.arete, "Kg": e.kg, "Nota": e.nota || "" })));
  hoja("Potreros", estadoPotreros().map((p) => ({ "Potrero": p.nombre, "Área (ha)": p.area ?? "", "Pasto": p.pasto || "", "Estado": ESTADO_POT[p.estado][0], "Días": p.dias ?? "", "Descanso meta": p.descanso })));
  XLSX.writeFile(wb, `Hato Claro ${cfg().nombre || "finca"} ${hoy()}.xlsx`);
}
function backup() {
  const data = { app: "hato-claro", version: APP_VERSION, fecha: new Date().toISOString(), datos: Object.fromEntries(COLS.map((c) => [c, S[c]])) };
  descargar(`copia-hato-claro-${hoy()}.json`, new Blob([JSON.stringify(data)], { type: "application/json" }));
  toast("Copia descargada. Guárdela en un lugar seguro.");
}
function quitarCarga() {
  const an = S.animales.filter((x) => x.importado), ev = S.eventos.filter((x) => x.importado);
  const ar = new Set(an.map((a) => a.arete)), fo = S.fotos.filter((f) => ar.has(f.arete));
  sheet(cab("Quitar los datos cargados") + `<p>Se borran los ${an.length} animales y ${ev.length} registros que vinieron en el archivo de carga${fo.length ? `, y ${fo.length} ${fo.length === 1 ? "foto" : "fotos"} de esos animales` : ""}.</p>
    <p class="small muted">${nubeActiva() ? "Se borran de este celular y de la nube, y también desaparecen en los celulares de los demás. " : ""}Lo que se haya registrado a mano después no se borra; si vuelve a cargar los mismos animales, se les vuelve a unir.</p>
    <button class="btn danger" type="button" id="qcOk">Quitar los datos cargados</button>`, (s) => {
    $("#qcOk", s).onclick = function () { confirmar(this, "Toque otra vez para borrarlos", () => guardarYcerrar(async () => {
      for (const e of ev) await del("eventos", e.id);
      for (const f of fo) await del("fotos", f.id);
      for (const a of an) await del("animales", a.id);
    }, `Listo: se quitaron ${an.length} animales y ${ev.length} registros`)); };
  });
}
function restaurar(file) {
  if (!file) return;
  const r = new FileReader();
  r.onload = () => {
    let d; try { d = JSON.parse(r.result); } catch (e) { return toast("Ese archivo no es una copia de Hato Claro"); }
    if (!d || d.app !== "hato-claro" || !d.datos) return toast("Ese archivo no es una copia de Hato Claro");
    if (d.tipo === "importacion") {
      const nuevos = (c) => (d.datos[c] || []).filter((o) => o && o.id && !S[c].some((x) => x.id === o.id));
      const na = nuevos("animales"), ne = nuevos("eventos");
      return sheet(cab("Cargar datos de la finca") + `<p>${esc(d.origen || "Datos para cargar")}.</p>
        <div class="facts small muted"><div>Animales activos<b>${na.filter((a) => a.estado !== "vendida").length}</b></div><div>Ya no están<b>${na.filter((a) => a.estado === "vendida").length}</b></div><div>Registros<b>${ne.length}</b></div></div>
        ${na.some((a) => a.estado === "vendida") ? `<p class="muted small">Los que "ya no están" no tienen registros recientes: quedan como Vendida / descarte con su historia y no se cuentan en el hato. Si alguno sigue en la finca, cámbiele el estado en su ficha.</p>` : ""}
        <p class="muted small">Se agregan a lo que ya tiene en este celular. No se borra nada. Los animales con dudas quedan marcados "Por revisar".</p>
        <button class="btn" type="button" id="iOk">Cargar</button>`,
        (s) => ($("#iOk", s).onclick = () => guardarYcerrar(async () => { for (const c of COLS) for (const o of nuevos(c)) await save(c, o); }, `Cargados: ${na.filter((a) => a.estado !== "vendida").length} animales activos y ${ne.length} registros`)));
    }
    sheet(cab("Restaurar copia") + `<p>Copia del ${esc(new Date(d.fecha).toLocaleDateString("es-CO"))} con ${(d.datos.animales || []).length} animales y ${(d.datos.entregas || []).length} entregas.</p><p class="muted">Lo que hay ahora en este celular se reemplaza por la copia.</p><button class="btn danger" type="button" id="rOk">Reemplazar mis datos</button>`,
      (s) => ($("#rOk", s).onclick = () => guardarYcerrar(async () => { await vaciarTodo(); for (const c of COLS) for (const o of d.datos[c] || []) if (o && o.id) await save(c, o); }, "Copia restaurada")));
  };
  r.readAsText(file);
}

/* ---------- datos de ejemplo (fechas relativas a hoy) ---------- */
async function cargarEjemplo() {
  const h = hoy(), d = (n) => add(h, n), E = { ejemplo: true };
  const animales = [
    ["101", "Lucero", "Holstein", "2020-03-14", "lactancia", "", "alta"], ["102", "Canela", "Normando", "2019-07-02", "lactancia", "", "alta"],
    ["103", "Mariposa", "Jersey", "2021-01-20", "lactancia", "", "media"], ["104", "Paloma", "Holstein", "2018-10-05", "lactancia", "", "baja"],
    ["105", "Estrella", "Cruce", "2021-09-11", "lactancia", "", "media"], ["106", "Negra", "Normando", "2019-02-27", "seca", "", ""],
    ["201", "Princesa", "Holstein", "2024-12-03", "novilla", "104", ""], ["301", "Nube", "Holstein × Normando", d(-44), "ternera", "102", ""],
    ["107", "Manchas", "Holstein", "2015-05-10", "lactancia", "", "baja"], ["302", "Toribio", "Holstein", d(-260), "ternera", "107", "", "M"], ["501", "Sultán", "Normando", "2019-04-18", "toro", "", "", "M"]];
  const pesosEj = { "101": 610, "104": 575, "107": 590 };
  for (const [arete, nombre, raza, nac, estado, madre, nivel, sexo] of animales) await save("animales", { id: arete, arete, nombre, raza, sexo: sexo || "H", nacimiento: nac, estado, madre, origen: "nacida", nivel, ...(pesosEj[arete] ? { peso: pesosEj[arete], pesoFecha: d(-10), pesoMetodo: "cinta" } : {}), ...E });
  const ev = [["101", "parto", -110], ["101", "servicio", -59, "Pajilla Holstein"], ["101", "prenez", -23, "Ecografía"], ["102", "parto", -44, "Parto normal", "301"],
    ["103", "parto", -189], ["103", "servicio", -146, "Toro Jersey"], ["103", "prenez", -110], ["104", "parto", -332], ["104", "servicio", -269, "Pajilla Holstein"], ["104", "prenez", -230, "Palpación"],
    ["105", "parto", -85], ["105", "servicio", -21, "Pajilla Gyr"], ["106", "parto", -402], ["106", "servicio", -245], ["106", "prenez", -207], ["106", "secado", -28], ["102", "vacuna", -8, "", "", "Aftosa"],
    ["107", "parto", -260, "", "302"], ["107", "servicio", -195, "Pajilla Holstein"], ["107", "servicio", -170, "Pajilla Holstein"], ["107", "servicio", -146, "Toro de la finca"], ["107", "vacia", -100, "Palpación"]];
  let i = 0;
  for (const [arete, tipo, off, nota, cria, producto] of ev) { const o = { id: "ej" + i++, arete, tipo, fecha: d(off), nota: nota || "", ...E }; if (cria) o.cria = cria; if (producto) o.producto = producto; await save("eventos", o); }
  await save("eventos", { id: "ej-t1", arete: "103", tipo: "tratamiento", fecha: d(-1), producto: "Antibiótico intramamario", retiroDias: 4, retiroHasta: d(3), nota: "Mastitis cuarto delantero", ...E });
  await save("eventos", { id: "ej-t2", arete: "107", tipo: "tratamiento", fecha: d(-210), producto: "Antibiótico intramamario", retiroDias: 4, retiroHasta: d(-206), nota: "Mastitis", ...E });
  await save("eventos", { id: "ej-t3", arete: "107", tipo: "tratamiento", fecha: d(-75), producto: "Antibiótico intramamario", retiroDias: 4, retiroHasta: d(-71), nota: "Mastitis", ...E });
  await save("eventos", { id: "ej-o1", arete: "105", tipo: "obs", obs: "Bajó la leche", fecha: d(0), nota: "", ...E });
  let seed = 7; const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  for (let k = 1; k <= 28; k++) { const base = 96 + (rnd() - 0.5) * 8 - (k <= 2 ? 6 : 0); const am = Math.round(base * 0.56), pm = Math.round(base - am); await save("entregas", { id: d(-k), fecha: d(-k), am, pm, litros: am + pm, nota: "", ...E }); }
  const cal = [[-28, 3.6, 3.15, 12.3, 280000, 60000], [-14, 3.5, 3.1, 12.1, 350000, 90000], [-2, 3.55, 3.12, 12.2, 430000, 70000]];
  for (const [off, grasa, proteina, solidos, ccs, ufc] of cal) await save("calidad", { id: "ejq" + off, fecha: d(off), grasa, proteina, solidos, ccs, ufc, ...E });
  if (!cfg().precioLitro) await save("config", { ...cfg(), precioLitro: 1850 });
  // potreros de ejemplo alrededor de la finca
  const [la, lo] = centroFinca(), dd = 0.0011;
  const caja = (dx, dy) => [[la + dy, lo + dx], [la + dy, lo + dx + dd], [la + dy + dd * 0.8, lo + dx + dd], [la + dy + dd * 0.8, lo + dx]];
  const pots = [["ejp1", "El Alto", caja(0, 0)], ["ejp2", "La Quebrada", caja(dd * 1.05, 0)], ["ejp3", "El Bajo", caja(0, -dd * 0.85)], ["ejp4", "Los Pinos", caja(dd * 1.05, -dd * 0.85)]];
  for (const [id, nombre, coords] of pots) await save("potreros", { id, nombre, coords, area: Math.round(areaHa(coords) * 100) / 100, pasto: "Kikuyo", descanso: 40, ocupaMax: 3, ...E });
  const ord = ["101", "102", "103", "104", "105", "107"];
  await save("ocupaciones", { id: "ejo1", potreroId: "ejp3", grupo: "En ordeño", animales: ord, entrada: d(-44), salida: d(-42), ...E });
  await save("ocupaciones", { id: "ejo2", potreroId: "ejp4", grupo: "En ordeño", animales: ord, entrada: d(-42), salida: d(-25), ...E });
  await save("ocupaciones", { id: "ejo3", potreroId: "ejp2", grupo: "En ordeño", animales: ord, entrada: d(-25), salida: d(-4), ...E });
  await save("ocupaciones", { id: "ejo4", potreroId: "ejp1", grupo: "En ordeño", animales: ord, entrada: d(-4), salida: null, ...E });
  await save("ocupaciones", { id: "ejo5", potreroId: "ejp3", grupo: "Secas", animales: ["106", "201"], entrada: d(-12), salida: null, ...E });
  const mes = hoy().slice(0, 8);
  const gas = [["Concentrado y sales", "20 bultos de concentrado", 1446000], ["Medicamentos y veterinario", "Visita del veterinario", 120000], ["Fertilizantes y potreros", "Urea para El Alto", 310000, "ejp1"], ["Inseminación y genética", "2 pajillas Holstein", 140000], ["Combustible, energía y agua", "Energía planta de ordeño", 185000]];
  let k = 0; for (const [categoria, descripcion, valor, potreroId] of gas) await save("gastos", { id: "ejg" + k, fecha: mes + pad(Math.min(Number(hoy().slice(8)), 2 + k * 4)), categoria, descripcion, valor, potreroId: potreroId || null, ...E }), k++;
  const cc = cfgCostos(); if (!(cc.fijos || []).length) await save("config", { ...cc, fijos: [{ id: "ejf1", descripcion: "Sueldo del ordeñador", valor: 1750000, categoria: "Mano de obra" }], familiarMes: 1423500, incluirFamiliar: true });
  const h7 = d(-3), h0 = add(h7, -6);
  for (const [arete, nombre, nac, ps] of [["401", "Pinto", d(-540), [[-90, 318], [-60, 340], [-30, 361], [-2, 384]]], ["402", "Canelo", d(-600), [[-90, 352], [-60, 371], [-30, 380], [-2, 386]]], ["403", "Mono", d(-700), [[-60, 431], [-30, 447], [-3, 462]]], ["302", null, null, [[-60, 165], [-30, 186], [-5, 205]]]]) {
    if (nombre) await save("animales", { id: arete, arete, nombre, raza: "Normando × Cebú", sexo: "M", nacimiento: nac, estado: "ceba", madre: "", origen: "comprada", proposito: "carne", ...E });
    let j = 0; for (const [off, kg] of ps) await save("eventos", { id: `ejw-${arete}-${j++}`, arete, tipo: "peso", fecha: d(off), kg, nota: "Báscula", ...E });
    const a = S.animales.find((x) => x.arete === arete); const u = ps[ps.length - 1]; await save("animales", { ...a, peso: u[1], pesoFecha: d(u[0]), pesoMetodo: "bascula" });
  }
  for (const [ar, ls] of [["101", [24, 23]], ["102", [26, 27]], ["103", [16, 15]], ["104", [9, 8]], ["105", [17, 15]], ["107", [8, 7]]]) { let j = 0; for (const off of [-40, -10]) await save("eventos", { id: `ejl-${ar}-${j}`, arete: ar, tipo: "leche", fecha: d(off), litros: ls[j++], nota: "", ...E }); }
  for (const [ar, ps] of [["201", [[-62, 268], [-31, 286], [-3, 301]]], ["301", [[-30, 52], [-2, 66]]]]) { let j = 0; for (const [off, kg] of ps) await save("eventos", { id: `ejw-${ar}-${j++}`, arete: ar, tipo: "peso", fecha: d(off), kg, nota: "Cinta", ...E }); }
  const semISO = (f) => { const x = D(f), t = new Date(Date.UTC(x.getFullYear(), x.getMonth(), x.getDate())), dia = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - dia); return Math.ceil(((t - new Date(Date.UTC(t.getUTCFullYear(), 0, 1))) / 864e5 + 1) / 7); };
  await save("liquidaciones", { id: "ejl1", comprador: "Colanta", semana: semISO(h7), anio: Number(h7.slice(0, 4)), desde: h0, hasta: h7, fechaLiquidacion: d(0), litros: 672, precioBase: 2130.16, ingresoBase: 1431468, stRef: 12.99,
    bonificaciones: [{ concepto: "BONIFICACIÓN POR RECUENTO BACTERIOL", porLitro: 89, total: 59808 }, { concepto: "BONIFICACIÓN POR FRÍO PROMEDIO SEM.", porLitro: 10, total: 6720 }, { concepto: "BONIFICACION FENOMENO DEL NIÑO", porLitro: 50, total: 33600 }],
    precioLitro: 2279.16, ingresoBruto: 1531596, fleteLitro: 105, flete: 70560, precioPagado: 2174.16, ingresoLeche: 1461036, deducciones: [{ concepto: "CUOTA DE FOMENTO GANADERO Y LECHERO", valor: 10957 }], totalDeducciones: 10957, neto: 1450079,
    compras: [{ grupo: "CONCENTRADOS Y SALES", kg: 400, valor: 709400 }], ...E });
}

/* ---------- arranque ---------- */
function registrarSW() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((reg) => {
    // Versión nueva lista: si no está llenando un formulario, se aplica sola; si está en uno, sale el aviso para no perder lo escrito
    const mostrar = (w) => {
      if (!document.querySelector(".sheet")) return w.postMessage("ACTUALIZAR");
      $("#avisoUpdate").hidden = false; $("#btnUpdate").onclick = () => w.postMessage("ACTUALIZAR");
    };
    if (reg.waiting && navigator.serviceWorker.controller) mostrar(reg.waiting);
    reg.addEventListener("updatefound", () => { const w = reg.installing; w && w.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) mostrar(w); }); });
    setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
  }).catch(() => {});
  let recargando = false; const habiaControlador = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (recargando || !habiaControlador) return; recargando = true; location.reload(); });
}
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); instalarEvt = e; if (vista === "mas") render(); });

$$(".tabbar button").forEach((b) => (b.onclick = () => setVista(b.dataset.v)));
$("#fab").onclick = menuRegistrar;
$("#btnVoz").onclick = abrirVoz;
$("#btnMas").onclick = () => setVista(vista === "mas" ? "inicio" : "mas");
document.addEventListener("keydown", (e) => { if (e.key === "Escape") cerrar(); });

(async () => {
  await cargar();
  setVista("inicio");
  cargarMercado();
  iniciarNube().then(() => { if (vista === "mas") render(); });
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", (e) => { if (e.data && e.data.abrir) setVista(e.data.abrir); });
  registrarSW();
})();
})();
