import { initializeApp } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  sendEmailVerification, sendPasswordResetEmail, updateProfile, signOut,
  GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, getDocs,
  onSnapshot, serverTimestamp, deleteField, writeBatch, query, orderBy, limit
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js";
import { firebaseConfig, AVISO_URL } from "./firebase-config.js";

// En la app instalada, el inicio de sesión con Google va por redirección y Safari (iPhone) solo la deja
// terminar si las páginas de acceso están en el mismo dominio que la app: se sirven copiadas en
// josehino.github.io/__/auth/ (repo JoseHino/josehino.github.io).
const instalada = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const app = initializeApp(
  instalada && location.hostname === "josehino.github.io" ? { ...firebaseConfig, authDomain: location.hostname } : firebaseConfig
);
const auth = getAuth(app);
auth.languageCode = "es"; // correos de verificación y contraseña en español
const db = getFirestore(app);

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const URL_VUELTA = location.origin + location.pathname;

// Que se comporte como una app: Safari (iPhone) ignora a veces la prohibición de zoom,
// así que se cortan aquí los pellizcos, salvo dentro de los mapas, que tienen su propio zoom.
const enMapa = (t) => t instanceof Element && !!t.closest(".leaflet-container");
for (const ev of ["gesturestart", "gesturechange", "gestureend"]) {
  document.addEventListener(ev, (e) => { if (!enMapa(e.target)) e.preventDefault(); }, { passive: false });
}
document.addEventListener("touchmove", (e) => { if (e.touches.length > 1 && !enMapa(e.target)) e.preventDefault(); }, { passive: false });

/* ---------- Estado ---------- */
let yo = null;          // usuario de Firebase
let soyAdmin = false;
let restaurantes = [];  // [{id, ...datos}]
let seleccionado = null;
let miPosicion = null;
const desuscribir = [];

/* ---------- Vistas ---------- */
function mostrar(id) {
  $$(".vista").forEach((v) => (v.hidden = v.id !== id));
}
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), 3200);
}
function limpiarSuscripciones() {
  while (desuscribir.length) desuscribir.pop()();
}

const ERRORES = {
  "auth/invalid-email": "Ese correo no parece válido.",
  "auth/missing-password": "Escribe una contraseña.",
  "auth/weak-password": "La contraseña debe tener al menos 6 caracteres.",
  "auth/email-already-in-use": "Ya hay una cuenta con ese correo. Prueba a entrar.",
  "auth/invalid-credential": "Correo o contraseña incorrectos.",
  "auth/wrong-password": "Correo o contraseña incorrectos.",
  "auth/user-not-found": "Correo o contraseña incorrectos.",
  "auth/too-many-requests": "Demasiados intentos. Espera un poco y vuelve a probar.",
  "auth/popup-closed-by-user": "Has cerrado la ventana de Google.",
  "auth/cancelled-popup-request": "Has cerrado la ventana de Google.",
  "auth/network-request-failed": "Sin conexión. Revisa internet.",
};
const textoError = (e) => ERRORES[e?.code] || "Algo ha fallado. Inténtalo de nuevo.";

/* ---------- Acceso ---------- */
let modo = "entrar";
$$(".pestana").forEach((b) =>
  b.addEventListener("click", () => {
    modo = b.dataset.modo;
    $$(".pestana").forEach((x) => x.classList.toggle("activa", x === b));
    $$(".solo-registro").forEach((x) => (x.hidden = modo !== "registro"));
    $("#b-acceso").textContent = modo === "registro" ? "Crear cuenta" : "Entrar";
    $("#f-acceso").clave.autocomplete = modo === "registro" ? "new-password" : "current-password";
    $("#acceso-error").hidden = true;
  })
);

$("#f-acceso").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const err = $("#acceso-error");
  err.hidden = true;
  const email = f.email.value.trim();
  const clave = f.clave.value;
  const btn = $("#b-acceso");
  btn.disabled = true;
  try {
    if (modo === "registro") {
      const nombre = f.nombre.value.trim();
      if (!nombre) throw { code: "x", message: "Escribe tu nombre." };
      const cred = await createUserWithEmailAndPassword(auth, email, clave);
      await updateProfile(cred.user, { displayName: nombre });
      await sendEmailVerification(cred.user, { url: URL_VUELTA });
      entrar(cred.user);
    } else {
      await signInWithEmailAndPassword(auth, email, clave);
    }
  } catch (e) {
    err.textContent = e.message && e.code === "x" ? e.message : textoError(e);
    err.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

$("#b-olvido").addEventListener("click", async () => {
  const email = $("#f-acceso").email.value.trim();
  const err = $("#acceso-error");
  if (!email) {
    err.textContent = "Escribe tu correo arriba y vuelve a pulsar.";
    err.hidden = false;
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email, { url: URL_VUELTA });
  } catch (e) { /* no revelamos si la cuenta existe */ }
  toast("Si hay una cuenta con ese correo, te llegará un enlace para cambiar la contraseña.");
});

// En la app instalada en la pantalla de inicio (sobre todo en el iPhone) las ventanas emergentes
// no vuelven a la app: ahí se entra con Google por redirección.
const esAppInstalada = () => instalada;
function errorAcceso(e) {
  const err = $("#acceso-error");
  err.textContent = textoError(e);
  err.hidden = false;
}
$("#b-google").addEventListener("click", async () => {
  const proveedor = new GoogleAuthProvider();
  proveedor.setCustomParameters({ prompt: "select_account" });
  try {
    if (esAppInstalada()) await signInWithRedirect(auth, proveedor);
    else await signInWithPopup(auth, proveedor);
  } catch (e) {
    if (e?.code === "auth/popup-blocked" || e?.code === "auth/operation-not-supported-in-this-environment") {
      try { await signInWithRedirect(auth, proveedor); } catch (e2) { errorAcceso(e2); }
    } else errorAcceso(e);
  }
});
getRedirectResult(auth).catch((e) => { console.error("[restaurantes] redirección:", e); errorAcceso(e); });

$$("[data-salir]").forEach((b) => b.addEventListener("click", () => signOut(auth)));

/* ---------- Verificación ---------- */
$("#b-reenviar").addEventListener("click", async () => {
  const m = $("#verif-msg");
  try {
    await sendEmailVerification(auth.currentUser, { url: URL_VUELTA });
    m.textContent = "Te hemos enviado otro correo.";
  } catch (e) {
    m.textContent = e.code === "auth/too-many-requests" ? "Ya te hemos enviado varios. Espera unos minutos." : textoError(e);
  }
  m.hidden = false;
});
$("#b-ya-verificado").addEventListener("click", async () => {
  await auth.currentUser.reload();
  if (auth.currentUser.emailVerified) {
    await auth.currentUser.getIdToken(true); // refresca el permiso con el correo ya verificado
    entrar(auth.currentUser);
  } else {
    const m = $("#verif-msg");
    m.textContent = "Todavía no consta como verificado. Abre el enlace del correo y vuelve a pulsar.";
    m.hidden = false;
  }
});

/* ---------- Flujo principal ---------- */
onAuthStateChanged(auth, (u) => {
  limpiarSuscripciones();
  if (!u) {
    yo = null;
    soyAdmin = false;
    mostrar("v-acceso");
    return;
  }
  entrar(u);
});

async function entrar(u) {
  yo = u;
  if (!u.emailVerified) {
    $("#verif-email").textContent = u.email;
    $("#verif-msg").hidden = true;
    mostrar("v-verificar");
    return;
  }
  mostrar("v-cargando");
  $("#cargando-msg").textContent = "Cargando…";
  $("#cargando-error").hidden = true;
  limpiarSuscripciones();
  try {
    await prepararAcceso(u);
  } catch (e) {
    console.error("[restaurantes] entrar:", e);
    $("#cargando-msg").textContent = "No se ha podido abrir. Pulsa «Reintentar».";
    $("#cargando-error").hidden = false;
  }
}
$("#b-reintentar").addEventListener("click", async () => {
  $("#cargando-msg").textContent = "Cargando…";
  $("#cargando-error").hidden = true;
  if (auth.currentUser) { await auth.currentUser.reload(); entrar(auth.currentUser); }
});

async function prepararAcceso(u) {
  // Si el correo se acaba de verificar, el permiso guardado aún dice "sin verificar": se renueva.
  const token = await u.getIdTokenResult();
  if (!token.claims.email_verified) await u.getIdToken(true);

  // ¿Es el administrador? Solo él puede leer la lista de usuarios.
  try {
    await getDocs(collection(db, "usuarios"));
    soyAdmin = true;
  } catch {
    soyAdmin = false;
  }

  const ref = doc(db, "usuarios", u.uid);
  let snap = await getDoc(ref);
  if (!snap.exists()) {
    const nombre = u.displayName || u.email.split("@")[0];
    await setDoc(ref, {
      email: u.email,
      nombre,
      estado: soyAdmin ? "aprobado" : "pendiente",
      creado: serverTimestamp(),
    });
    if (!soyAdmin) avisarSolicitud(nombre, u.email);
    snap = await getDoc(ref);
  }

  if (soyAdmin) return abrirApp();

  // Escucha su ficha: en cuanto el admin le apruebe, entra solo.
  desuscribir.push(
    onSnapshot(ref, (s) => {
      const estado = s.data()?.estado;
      if (estado === "aprobado") {
        if ($("#v-app").hidden) abrirApp();
      } else {
        limpiarDatos();
        $("#pend-titulo").textContent = estado === "rechazado" ? "Acceso no concedido" : "Solicitud enviada";
        $("#pend-texto").textContent =
          estado === "rechazado"
            ? "El administrador no ha dado acceso a esta cuenta. Si crees que es un error, contacta con él."
            : "Tu correo está verificado. Ahora falta que el administrador te dé acceso. En cuanto lo haga, esta pantalla se abrirá sola.";
        mostrar("v-pendiente");
      }
    })
  );
}

// Avisa por correo al administrador (FormSubmit). Si falla, no pasa nada:
// la solicitud ya está guardada y se ve en «Solicitudes».
function avisarSolicitud(nombre, email) {
  if (!AVISO_URL) return;
  fetch(AVISO_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      _subject: `Restaurantes favoritos: ${nombre} pide acceso`,
      _template: "box",
      _captcha: "false",
      nombre,
      correo: email,
      que_hacer: `Abre la app (${URL_VUELTA}) y pulsa Solicitudes para darle acceso o rechazarlo.`,
    }),
  }).catch(() => {});
}

let desRest = null;
function limpiarDatos() {
  if (desRest) { desRest(); desRest = null; }
  restaurantes = [];
}

function abrirApp() {
  mostrar("v-app");
  const nombre = yo.displayName || yo.email;
  $("#mi-nombre").textContent = nombre;
  $("#mi-email").textContent = yo.email;
  $("#mi-inicial").textContent = nombre.trim()[0]?.toUpperCase() || "?";
  $("#b-admin").hidden = !soyAdmin;
  iniciarMapa();
  setTimeout(() => mapa.invalidateSize(), 50);

  limpiarDatos();
  desRest = onSnapshot(
    collection(db, "restaurantes"),
    (qs) => {
      restaurantes = qs.docs.map((d) => ({ id: d.id, ...d.data() }));
      pintar();
      if (seleccionado && $("#d-ficha").open) abrirFicha(seleccionado);
      if (tarjetaId) { const r = restaurantes.find((x) => x.id === tarjetaId); r ? pintarTarjeta(r) : cerrarTarjeta(); }
    },
    (e) => toast("No se pudieron cargar los restaurantes.")
  );
  desuscribir.push(() => limpiarDatos());

  if (soyAdmin) {
    desuscribir.push(
      onSnapshot(collection(db, "usuarios"), (qs) => {
        usuarios = qs.docs.map((d) => ({ id: d.id, ...d.data() }));
        const n = usuarios.filter((x) => x.estado === "pendiente").length;
        $("#n-pendientes").textContent = n;
        $("#n-pendientes").hidden = !n;
        if ($("#d-admin").open) pintarAdmin();
      })
    );
  }
}

/* ---------- Menú ---------- */
$("#b-menu").addEventListener("click", (e) => {
  e.stopPropagation();
  $("#menu").hidden = !$("#menu").hidden;
});
document.addEventListener("click", (e) => {
  if (!$("#menu").contains(e.target)) $("#menu").hidden = true;
});

/* ---------- Utilidades de datos ---------- */
function media(r) {
  const v = Object.values(r.valoraciones || {}).map((x) => x.nota).filter((n) => n > 0);
  return v.length ? { nota: v.reduce((a, b) => a + b, 0) / v.length, n: v.length } : { nota: 0, n: 0 };
}
const probado = (r) => media(r).n > 0;
const quiero = (r) => !!yo && !!(r.quieroIr || {})[yo.uid];
const ES_TEL = /^[+\d][\d\s.-]{6,}$/;
function telDe(r) {
  if (r.telefono) return r.telefono.trim();
  const c = (r.contacto || "").trim();
  return ES_TEL.test(c) ? c : "";
}
function webDe(r) {
  const c = (r.contacto || "").trim();
  if (/^https?:\/\//i.test(c)) return c;
  return /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(c) ? "https://" + c : "";
}
// Botones para ir: Google Maps (abre la app si está instalada), Waze, llamar y web
// (corto = en la tarjeta del mapa: icono encima y texto breve, para que quepan todos en el móvil)
function botonesIr(r, corto = false) {
  const tel = telDe(r), web = webDe(r);
  const boton = (href, icono, texto, nueva = true) =>
    `<a class="btn pequeno accion" ${nueva ? 'target="_blank" rel="noopener"' : ""} href="${href}"><span class="ico">${icono}</span> <span>${texto}</span></a>`;
  return [
    boton(`https://www.google.com/maps/dir/?api=1&destination=${r.lat},${r.lng}`, "🧭", corto ? "Llegar" : "Cómo llegar"),
    boton(`https://waze.com/ul?ll=${r.lat},${r.lng}&navigate=yes`, "🚗", "Waze"),
    tel ? boton(`tel:${esc(tel.replace(/[\s.-]/g, ""))}`, "📞", "Llamar", false) : "",
    web ? boton(esc(web), "🌐", "Web") : "",
  ].join("");
}
const fmtNota = (n) => n.toLocaleString("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const euros = (p) => (p ? "€".repeat(p) : "");
function distanciaKm(a, b) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const fmtKm = (km) => (km < 1 ? `${Math.round(km * 1000)} m` : `${km.toLocaleString("es-ES", { maximumFractionDigits: 1 })} km`);

/* ---------- Mapa ---------- */
let mapa = null, capa = null;
const marcadores = new Map();
function iniciarMapa() {
  if (mapa) return;
  mapa = L.map("mapa", { zoomControl: true }).setView([40.2, -3.7], 6);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(mapa);
  capa = L.featureGroup().addTo(mapa);
  mapa._encuadrado = false;
  mapa.on("click", () => cerrarTarjeta());
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (p) => { miPosicion = { lat: p.coords.latitude, lng: p.coords.longitude }; pintarMiPosicion(miPosicion.lat, miPosicion.lng, p.coords.accuracy); pintar(); },
      () => {},
      { maximumAge: 600000, timeout: 8000 }
    );
  }
}
function icono(r, sel) {
  const m = media(r);
  const clase = (m.n ? "" : " por-probar") + (quiero(r) ? " quiero" : "") + (sel ? " sel" : "");
  return L.divIcon({
    className: "",
    html: `<div class="pin${clase}"><span>${m.n ? fmtNota(m.nota) : "🔖"}</span></div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 30],
  });
}

/* ---------- Filtros y lista ---------- */
["#q", "#f-cocina", "#f-nota", "#f-orden"].forEach((s) => $(s).addEventListener("input", pintar));
let tipoFiltro = "";
$("#f-tipo").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tipo]");
  if (!b) return;
  tipoFiltro = b.dataset.tipo;
  $$("#f-tipo .seg").forEach((x) => x.classList.toggle("activo", x === b));
  pintar();
});

function filtrados() {
  const q = $("#q").value.trim().toLowerCase();
  const coc = $("#f-cocina").value;
  const min = +$("#f-nota").value;
  let l = restaurantes.filter((r) => {
    if (coc && (r.cocina || "").toLowerCase() !== coc) return false;
    if (tipoFiltro === "probados" && !probado(r)) return false;
    if (tipoFiltro === "porprobar" && probado(r)) return false;
    if (tipoFiltro === "quiero" && !quiero(r)) return false;
    if (min && media(r).nota < min) return false;
    if (q && !`${r.nombre} ${r.direccion} ${r.cocina}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const orden = $("#f-orden").value;
  const cmp = {
    nota: (a, b) => media(b).nota - media(a).nota || a.nombre.localeCompare(b.nombre, "es"),
    reciente: (a, b) => (b.creado?.seconds || 0) - (a.creado?.seconds || 0),
    nombre: (a, b) => a.nombre.localeCompare(b.nombre, "es"),
    cerca: (a, b) => (miPosicion ? distanciaKm(miPosicion, a) - distanciaKm(miPosicion, b) : 0),
  }[orden];
  return l.sort(cmp);
}

function pintar() {
  if (!mapa) return;
  // Opciones de cocina
  const sel = $("#f-cocina");
  const actual = sel.value;
  const cocinas = [...new Set(restaurantes.map((r) => (r.cocina || "").trim().toLowerCase()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  sel.innerHTML = `<option value="">Toda cocina</option>` + cocinas.map((c) => `<option value="${esc(c)}">${esc(c[0].toUpperCase() + c.slice(1))}</option>`).join("");
  sel.value = cocinas.includes(actual) ? actual : "";
  $("#cocinas").innerHTML = cocinas.map((c) => `<option value="${esc(c[0].toUpperCase() + c.slice(1))}">`).join("");

  const l = filtrados();
  $("#contador").textContent = restaurantes.length
    ? `${l.length} de ${restaurantes.length} restaurante${restaurantes.length === 1 ? "" : "s"}`
    : "";
  $("#lista").innerHTML = l.length
    ? l.map((r) => {
        const m = media(r);
        const dist = miPosicion ? ` · ${fmtKm(distanciaKm(miPosicion, r))}` : "";
        return `<li class="item${seleccionado === r.id ? " sel" : ""}" data-id="${r.id}">
          <div class="item-cab"><h3>${esc(r.nombre)}</h3>
          ${m.n ? `<span class="nota-mini ${claseNota(m.nota)}">${fmtNota(m.nota)}</span>` : `<span class="etiqueta por-probar">Por probar</span>`}</div>
          ${quiero(r) ? `<div class="meta"><span class="etiqueta quiero">🔖 En tu lista de «Quiero ir»</span></div>` : ""}
          <div class="meta">${esc([r.cocina, euros(r.precio)].filter(Boolean).join(" · "))}${dist}</div>
          <div class="meta">${esc(r.direccion || "")}</div></li>`;
      }).join("")
    : `<li class="vacio">${restaurantes.length ? (tipoFiltro === "quiero" ? "Aún no tienes sitios en «Quiero ir».<br>Ábrelos y pulsa <strong>🔖 Quiero ir</strong>, o añade uno nuevo eligiendo «Quiero ir»." : "Ningún restaurante coincide con los filtros.") : "Todavía no hay restaurantes.<br>Pulsa <strong>+ Añadir</strong> para poner el primero."}</li>`;

  // Marcadores
  const ids = new Set(l.map((r) => r.id));
  for (const [id, mk] of marcadores) if (!ids.has(id)) { capa.removeLayer(mk); marcadores.delete(id); }
  for (const r of l) {
    let mk = marcadores.get(r.id);
    if (!mk) {
      mk = L.marker([r.lat, r.lng]).on("click", () => mostrarTarjeta(r.id));
      marcadores.set(r.id, mk);
      capa.addLayer(mk);
    }
    mk.setLatLng([r.lat, r.lng]).setIcon(icono(r, seleccionado === r.id));
    mk.bindTooltip(r.nombre, { direction: "top", offset: [0, -28] });
  }
  if (!mapa._encuadrado && l.length) {
    mapa.fitBounds(capa.getBounds(), { padding: [40, 40], maxZoom: 15 });
    mapa._encuadrado = true;
  }
}

$("#lista").addEventListener("click", (e) => {
  const li = e.target.closest(".item");
  if (!li) return;
  const r = restaurantes.find((x) => x.id === li.dataset.id);
  if (esMovil()) ponerLista(false);   // en el móvil, volver al mapa
  if (r) mapa.setView([r.lat, r.lng], Math.max(mapa.getZoom(), 15), { animate: false });
  mostrarTarjeta(li.dataset.id, true);
});

/* ---------- Tarjeta sobre el mapa (al tocar una chincheta) ---------- */
let tarjetaId = null;
const miniaturas = new Map(); // id → primera foto (o "" si no tiene)
function mostrarTarjeta(id, centrar = false) {
  const r = restaurantes.find((x) => x.id === id);
  if (!r) return cerrarTarjeta();
  tarjetaId = id;
  seleccionado = id;
  pintar();
  pintarTarjeta(r);
  const t = $("#tarjeta");
  t.hidden = false;
  $("#b-aqui").hidden = true;
  // que la chincheta no quede tapada por la tarjeta
  const tapa = t.offsetHeight + 24;
  const p = mapa.latLngToContainerPoint([r.lat, r.lng]);
  const alto = mapa.getSize().y;
  if (centrar || p.y > alto - tapa - 20 || p.y < 40) {
    const destino = mapa.project([r.lat, r.lng], mapa.getZoom()).add([0, tapa / 2]);
    mapa.panTo(mapa.unproject(destino, mapa.getZoom()));
  }
  if (!miniaturas.has(id)) {
    miniaturas.set(id, null);
    getDocs(query(collection(db, "restaurantes", id, "fotos"), orderBy("fecha", "desc"), limit(1)))
      .then((qs) => {
        miniaturas.set(id, qs.docs[0]?.data().mini || "");
        if (tarjetaId === id) pintarTarjeta(restaurantes.find((x) => x.id === id) || r);
      })
      .catch(() => miniaturas.delete(id));
  }
}
function pintarTarjeta(r) {
  const m = media(r);
  const mini = miniaturas.get(r.id);
  const dist = miPosicion ? fmtKm(distanciaKm(miPosicion, r)) : "";
  $("#tarjeta").innerHTML = `
    <button class="cerrar-x tm-cerrar" data-cerrar-tarjeta aria-label="Cerrar">×</button>
    <div class="tm-cuerpo" data-ver-ficha role="button" tabindex="0" aria-label="Ver la ficha de ${esc(r.nombre)}">
      <div class="tm-foto">${mini ? `<img src="${mini}" alt="">` : "<span>🍽️</span>"}</div>
      <div class="tm-datos">
        <h3>${esc(r.nombre)}</h3>
        <div class="meta">${m.n ? `<span class="nota-mini ${claseNota(m.nota)}">${fmtNota(m.nota)}</span> <span class="tenue">${m.n} nota${m.n === 1 ? "" : "s"}</span>` : `<span class="etiqueta por-probar">Por probar</span>`}
          ${quiero(r) ? ` <span class="etiqueta quiero">🔖 Quiero ir</span>` : ""}</div>
        <div class="meta tenue">${esc([r.cocina, euros(r.precio), dist].filter(Boolean).join(" · "))}</div>
      </div>
    </div>
    <div class="tm-acciones">${botonesIr(r, true)}<button class="btn pequeno primario accion" data-ver-ficha><span class="ico">📋</span> <span>Ficha</span></button></div>`;
}
function cerrarTarjeta() {
  if (!tarjetaId) return;
  tarjetaId = null;
  $("#tarjeta").hidden = true;
  $("#b-aqui").hidden = false;
  if (!$("#d-ficha").open) { seleccionado = null; pintar(); }
}
$("#tarjeta").addEventListener("click", (e) => {
  if (e.target.closest("[data-cerrar-tarjeta]")) return cerrarTarjeta();
  if (e.target.closest("[data-ver-ficha]") && !e.target.closest("a")) {
    const id = tarjetaId;
    cerrarTarjeta();
    abrirFicha(id);
  }
});
$("#tarjeta").addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches(".tm-cuerpo")) { e.preventDefault(); e.target.click(); }
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !document.querySelector("dialog[open]")) cerrarTarjeta(); });

/* ---------- Mostrar / ocultar la lista (más mapa) ---------- */
const esMovil = () => matchMedia("(max-width: 760px)").matches;
function listaVisible() {
  const app = $("#v-app");
  return esMovil() ? app.classList.contains("lista-movil") : !app.classList.contains("lista-oculta");
}
function ponerLista(ver) {
  const app = $("#v-app");
  if (esMovil()) app.classList.toggle("lista-movil", ver);
  else app.classList.toggle("lista-oculta", !ver);
  const b = $("#b-lista");
  b.textContent = ver ? "🗺️ Mapa" : "☰ Lista";
  b.setAttribute("aria-pressed", String(ver));
  if (mapa) setTimeout(() => mapa.invalidateSize(), 50);
}
$("#b-lista").addEventListener("click", () => ponerLista(!listaVisible()));
matchMedia("(max-width: 760px)").addEventListener("change", () => ponerLista(!esMovil()));
ponerLista(!esMovil());

/* ---------- Ficha ---------- */
let fichaAbierta = null;   // id del restaurante cuya ficha está abierta
let desFicha = [];         // escuchas de fotos y comentarios de esa ficha
let fotosFicha = [], comentFicha = [];
const miNombre = () => yo.displayName || yo.email.split("@")[0];
const claseNota = (n) => (n >= 8 ? "alta" : n >= 6 ? "media" : "baja");
const fechaCorta = (ts) => ts?.toDate ? ts.toDate().toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" }) : "ahora";

function cerrarSubsFicha() {
  desFicha.forEach((f) => f());
  desFicha = [];
  fichaAbierta = null;
}

function abrirFicha(id) {
  const r = restaurantes.find((x) => x.id === id);
  if (!r) { $("#d-ficha").close(); return; }
  seleccionado = id;
  pintar();
  if (fichaAbierta !== id) {
    cerrarSubsFicha();
    fichaAbierta = id;
    fotosFicha = []; comentFicha = [];
    montarFicha(id);
    desFicha.push(onSnapshot(collection(db, "restaurantes", id, "fotos"), (qs) => {
      fotosFicha = qs.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.fecha?.seconds ?? 9e9) - (a.fecha?.seconds ?? 9e9));
      pintarFotos();
    }, () => {}));
    desFicha.push(onSnapshot(collection(db, "restaurantes", id, "comentarios"), (qs) => {
      comentFicha = qs.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.fecha?.seconds ?? 9e9) - (b.fecha?.seconds ?? 9e9));
      pintarComentarios();
    }, () => {}));
  }
  pintarCabFicha(r);
  pintarNotas(r);
  pintarFotos();
  pintarComentarios();
  if (!$("#d-ficha").open) $("#d-ficha").showModal();
}
$("#d-ficha").addEventListener("close", () => { cerrarSubsFicha(); seleccionado = null; pintar(); });

const restActual = () => restaurantes.find((x) => x.id === fichaAbierta);
const puedoModerar = (autorUid) => autorUid === yo.uid || soyAdmin || restActual()?.autorUid === yo.uid;

function montarFicha(id) {
  $("#ficha").innerHTML = `
    <div class="ficha-cab"><div><h2 id="fc-nombre"></h2><div id="fc-nota"></div></div>
      <button class="cerrar-x" data-cerrar aria-label="Cerrar">×</button></div>
    <div id="fc-info"></div>

    <section class="bloque">
      <div class="bloque-cab"><h3>Tu nota</h3><button class="enlace" id="b-quitar-nota" hidden>Quitar mi nota</button></div>
      <div class="notas-input" id="mi-nota"></div>
      <ul class="notas-lista" id="fc-notas"></ul>
      <div class="quiero-fila">
        <button class="btn pequeno" id="b-quiero" aria-pressed="false">🔖 Quiero ir</button>
        <span class="tenue pequeno" id="fc-quieren"></span>
      </div>
    </section>

    <section class="bloque">
      <div class="bloque-cab"><h3>Fotos</h3>
        <label class="btn pequeno">📷 Añadir fotos<input type="file" id="fc-file" accept="image/*" multiple hidden></label></div>
      <div class="galeria" id="fc-fotos"></div>
    </section>

    <section class="bloque">
      <h3>Comentarios</h3>
      <ul class="opiniones" id="fc-coments"></ul>
      <textarea id="fc-texto" rows="2" maxlength="1000" placeholder="¿Qué pediste? ¿Qué tal el sitio?"></textarea>
      <div class="acciones"><button class="btn primario pequeno" id="b-publicar">Publicar comentario</button></div>
    </section>`;

  crearSelectorNota($("#mi-nota"), 0, async (n) => {
    try {
      const cambios = { [`valoraciones.${yo.uid}`]: { nota: n, nombre: miNombre(), fecha: serverTimestamp() } };
      const r = restActual();
      if (r && quiero(r)) cambios[`quieroIr.${yo.uid}`] = deleteField(); // ya has ido: sale de «Quiero ir»
      await updateDoc(doc(db, "restaurantes", id), cambios);
      toast(r && quiero(r) ? `Nota guardada: ${n}/10. Sale de tu lista de «Quiero ir».` : `Nota guardada: ${n}/10`);
    } catch { toast("No se pudo guardar la nota."); }
  });
  $("#b-quiero").onclick = async () => {
    const r = restActual();
    if (!r) return;
    const ya = quiero(r);
    try {
      await updateDoc(doc(db, "restaurantes", id), {
        [`quieroIr.${yo.uid}`]: ya ? deleteField() : { nombre: miNombre(), fecha: serverTimestamp() },
      });
      toast(ya ? "Quitado de tu lista de «Quiero ir»." : "Añadido a tu lista de «Quiero ir».");
    } catch { toast("No se pudo guardar."); }
  };
  $("#b-quitar-nota").onclick = async () => {
    try {
      await updateDoc(doc(db, "restaurantes", id), { [`valoraciones.${yo.uid}`]: deleteField() });
      toast("Nota quitada.");
    } catch { toast("No se pudo quitar."); }
  };
  $("#fc-file").onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    await subirFotos(id, files);
  };
  $("#b-publicar").onclick = async () => {
    const texto = $("#fc-texto").value.trim();
    if (!texto) return;
    const b = $("#b-publicar");
    b.disabled = true;
    try {
      await publicarComentario(id, texto);
      $("#fc-texto").value = "";
    } catch { toast("No se pudo publicar."); }
    b.disabled = false;
  };
  $("#fc-coments").onclick = async (e) => {
    const b = e.target.closest("[data-borrar-com]");
    if (!b) return;
    if (b.dataset.confirmar !== "1") { b.dataset.confirmar = "1"; b.textContent = "¿Borrar?"; return; }
    try { await deleteDoc(doc(db, "restaurantes", id, "comentarios", b.dataset.borrarCom)); } catch { toast("No se pudo borrar."); }
  };
  $("#fc-fotos").onclick = (e) => {
    const b = e.target.closest("[data-foto]");
    if (b) verFoto(id, b.dataset.foto);
  };
}

function pintarCabFicha(r) {
  const m = media(r);
  const tel = telDe(r), web = webDe(r);
  const puedoEditar = r.autorUid === yo.uid || soyAdmin;
  $("#fc-nombre").textContent = r.nombre;
  $("#fc-nota").innerHTML = m.n
    ? `<span class="nota-grande ${claseNota(m.nota)}">${fmtNota(m.nota)}</span><span class="tenue pequeno"> /10 · ${m.n} nota${m.n === 1 ? "" : "s"}</span>`
    : `<span class="tenue pequeno">Aún sin notas</span>`;
  $("#fc-info").innerHTML = `
    <div class="chips">
      ${r.cocina ? `<span class="chip">${esc(r.cocina)}</span>` : ""}
      ${r.precio ? `<span class="chip">${euros(r.precio)}</span>` : ""}
      ${miPosicion ? `<span class="chip">a ${fmtKm(distanciaKm(miPosicion, r))}</span>` : ""}
    </div>
    <div class="botones-ir">${botonesIr(r)}</div>
    ${r.direccion ? `<p class="pequeno">📍 ${esc(r.direccion)}</p>` : ""}
    ${tel ? `<p class="pequeno">📞 <a href="tel:${esc(tel.replace(/[\s.-]/g, ""))}">${esc(tel)}</a></p>` : ""}
    ${web ? `<p class="pequeno">🌐 <a href="${esc(web)}" target="_blank" rel="noopener">${esc(web.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""))}</a></p>` : ""}
    <p class="pequeno tenue">Añadido por ${esc(r.autorNombre || "alguien")}</p>
    ${puedoEditar ? `<div class="acciones izq"><button class="btn pequeno" id="b-editar">Editar</button><button class="btn pequeno peligro" id="b-borrar">Borrar</button></div>` : ""}`;
  if (puedoEditar) {
    $("#b-editar").onclick = () => { $("#d-ficha").close(); abrirEditor(r); };
    $("#b-borrar").onclick = async (e) => {
      const b = e.currentTarget;
      if (b.dataset.confirmar !== "1") { b.dataset.confirmar = "1"; b.textContent = "¿Seguro? Se borran también fotos y comentarios"; return; }
      b.disabled = true;
      try {
        await borrarRestaurante(r.id);
        $("#d-ficha").close();
        toast("Restaurante borrado.");
      } catch { toast("No se pudo borrar."); b.disabled = false; }
    };
  }
}

function pintarNotas(r) {
  const mia = (r.valoraciones || {})[yo.uid];
  $("#mi-nota")._fijar?.(mia?.nota || 0);
  $("#b-quitar-nota").hidden = !mia;
  const notas = Object.entries(r.valoraciones || {}).sort((a, b) => b[1].nota - a[1].nota);
  $("#fc-notas").innerHTML = notas.map(([uid, v]) =>
    `<li><span class="nota-mini ${claseNota(v.nota)}">${v.nota}</span> ${esc(v.nombre || "Alguien")}${uid === yo.uid ? " (tú)" : ""}</li>`).join("");
  const ya = quiero(r);
  const bq = $("#b-quiero");
  bq.textContent = ya ? "✓ En tu lista de «Quiero ir»" : "🔖 Quiero ir";
  bq.classList.toggle("activo", ya);
  bq.setAttribute("aria-pressed", String(ya));
  const otros = Object.entries(r.quieroIr || {}).filter(([uid]) => uid !== yo.uid).map(([, v]) => v.nombre || "Alguien");
  $("#fc-quieren").textContent = otros.length ? `También quiere${otros.length === 1 ? "" : "n"} ir: ${otros.join(", ")}` : "";
}

function pintarFotos() {
  const cont = $("#fc-fotos");
  if (!cont) return;
  cont.innerHTML = fotosFicha.length
    ? fotosFicha.map((f) => `<button class="mini" data-foto="${f.id}" title="Foto de ${esc(f.autorNombre || "")}"><img src="${f.mini}" alt="Foto de ${esc(f.autorNombre || "alguien")}" loading="lazy"></button>`).join("")
    : `<p class="tenue pequeno">Sin fotos todavía.</p>`;
}

function pintarComentarios() {
  const ul = $("#fc-coments");
  if (!ul) return;
  ul.innerHTML = comentFicha.map((c) => `
    <li><div class="item-cab"><span class="quien">${esc(c.autorNombre || "Alguien")}${c.autorUid === yo.uid ? " (tú)" : ""}</span>
      <span class="tenue pequeno">${fechaCorta(c.fecha)}${puedoModerar(c.autorUid) ? ` · <button class="enlace en-linea" data-borrar-com="${c.id}">Borrar</button>` : ""}</span></div>
      <p>${esc(c.texto)}</p></li>`).join("") || `<li class="tenue pequeno sin-linea">Nadie ha comentado aún.</li>`;
}

function crearSelectorNota(cont, inicial, alElegir) {
  let v = inicial;
  cont.innerHTML = Array.from({ length: 10 }, (_, i) => i + 1)
    .map((i) => `<button type="button" data-v="${i}" class="${claseNota(i)}" aria-label="Nota ${i}">${i}</button>`).join("");
  const refrescar = () => $$("button", cont).forEach((b) => b.classList.toggle("on", +b.dataset.v === v));
  cont.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    v = +b.dataset.v;
    refrescar();
    alElegir?.(v);
  };
  cont._fijar = (n) => { v = n; refrescar(); };
  refrescar();
  return { valor: () => v };
}

/* ---------- Comentarios y fotos ---------- */
function publicarComentario(rid, texto) {
  return addDoc(collection(db, "restaurantes", rid, "comentarios"), {
    texto, autorUid: yo.uid, autorNombre: miNombre(), fecha: serverTimestamp(),
  });
}

// Reduce la foto en el navegador (las fotos del móvil pesan varios MB).
function cargarImagen(file) {
  return new Promise((ok, mal) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); ok(img); };
    img.onerror = () => { URL.revokeObjectURL(url); mal(new Error("imagen")); };
    img.src = url;
  });
}
function aJpeg(img, lado, limite) {
  let max = lado, calidad = 0.82, url = "";
  for (let intento = 0; intento < 12; intento++) {
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    url = c.toDataURL("image/jpeg", calidad);
    if (url.length <= limite) return url;
    if (calidad > 0.5) calidad -= 0.1; else max = Math.round(max * 0.8);
  }
  throw new Error("demasiado grande");
}
async function subirFotos(rid, files) {
  const imgs = files.filter((f) => f.type.startsWith("image/"));
  if (!imgs.length) return;
  let hechas = 0;
  for (const file of imgs) {
    toast(`Subiendo foto ${hechas + 1} de ${imgs.length}…`);
    try {
      const img = await cargarImagen(file);
      const grande = aJpeg(img, 1600, 850000);
      const mini = aJpeg(img, 360, 50000);
      const ref = doc(collection(db, "restaurantes", rid, "fotos"));
      const lote = writeBatch(db);
      lote.set(doc(db, "restaurantes", rid, "fotosHD", ref.id), { img: grande, autorUid: yo.uid });
      lote.set(ref, { mini, autorUid: yo.uid, autorNombre: miNombre(), fecha: serverTimestamp() });
      await lote.commit();
      hechas++;
    } catch (e) {
      console.error("[restaurantes] foto:", e);
      toast(`No se pudo subir «${file.name}».`);
    }
  }
  if (hechas) toast(hechas === 1 ? "Foto subida." : `${hechas} fotos subidas.`);
}

async function verFoto(rid, fid) {
  const f = fotosFicha.find((x) => x.id === fid);
  if (!f) return;
  const d = $("#d-foto");
  $("#foto-img").src = f.mini;
  $("#foto-pie").textContent = `${f.autorNombre || "Alguien"} · ${fechaCorta(f.fecha)}`;
  const b = $("#b-borrar-foto");
  b.hidden = !puedoModerar(f.autorUid);
  b.textContent = "Borrar foto";
  b.dataset.confirmar = "";
  b.onclick = async () => {
    if (b.dataset.confirmar !== "1") { b.dataset.confirmar = "1"; b.textContent = "¿Seguro?"; return; }
    try {
      const lote = writeBatch(db);
      lote.delete(doc(db, "restaurantes", rid, "fotos", fid));
      lote.delete(doc(db, "restaurantes", rid, "fotosHD", fid));
      await lote.commit();
      d.close();
      toast("Foto borrada.");
    } catch { toast("No se pudo borrar la foto."); }
  };
  d.showModal();
  try {
    const hd = await getDoc(doc(db, "restaurantes", rid, "fotosHD", fid));
    if (hd.exists() && d.open) $("#foto-img").src = hd.data().img;
  } catch {}
}

async function borrarRestaurante(rid) {
  for (const sub of ["fotos", "fotosHD", "comentarios"]) {
    const qs = await getDocs(collection(db, "restaurantes", rid, sub));
    for (let i = 0; i < qs.docs.length; i += 400) {
      const lote = writeBatch(db);
      qs.docs.slice(i, i + 400).forEach((d) => lote.delete(d.ref));
      await lote.commit();
    }
  }
  await deleteDoc(doc(db, "restaurantes", rid));
}

/* ---------- Alta / edición ---------- */
let editando = null, mapaEd = null, pinEd = null, ubic = null, estrellasEd = null, yaIdo = true;
function ponerYaIdo(v) {
  yaIdo = v;
  $$("#ed-tipo .pestana").forEach((b) => b.classList.toggle("activa", (b.dataset.ido === "1") === v));
  $("#ed-notas").hidden = !v;
  $("#ed-leyenda").textContent = v ? "Tu nota (1 a 10)" : "Comentario y fotos (opcional)";
}
$("#ed-tipo").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ido]");
  if (b) ponerYaIdo(b.dataset.ido === "1");
});

$("#b-nuevo").addEventListener("click", () => abrirEditor(null));

function ponerUbicacion(lat, lng, centrar = true) {
  ubic = { lat, lng };
  if (!pinEd) {
    pinEd = L.marker([lat, lng], { draggable: true }).addTo(mapaEd);
    pinEd.on("dragend", () => { const p = pinEd.getLatLng(); ubic = { lat: p.lat, lng: p.lng }; direccionInversa(p.lat, p.lng); });
  } else pinEd.setLatLng([lat, lng]);
  if (centrar) mapaEd.setView([lat, lng], 17);
}

function abrirEditor(r) {
  editando = r;
  const f = $("#f-rest");
  f.reset();
  $("#ed-error").hidden = true;
  $("#ed-resultados").hidden = true;
  $("#ed-titulo").textContent = r ? "Editar restaurante" : "Añadir restaurante";
  $("#ed-valoracion").hidden = !!r; // al editar, la valoración se cambia desde la ficha
  $("#ed-tipo").hidden = !!r;
  ponerYaIdo(true);
  f.nombre.value = r?.nombre || "";
  f.direccion.value = r?.direccion || "";
  f.cocina.value = r?.cocina || "";
  f.precio.value = r?.precio || 0;
  f.telefono.value = r ? telDe(r) : "";
  f.contacto.value = r ? (webDe(r) || (telDe(r) ? "" : r.contacto || "")) : "";
  estrellasEd = crearSelectorNota($("#ed-notas"), 0);
  $("#d-editar").showModal();

  if (!mapaEd) {
    mapaEd = L.map("mapa-ed").setView(mapa.getCenter(), mapa.getZoom());
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap" }).addTo(mapaEd);
    mapaEd.on("click", (e) => { ponerUbicacion(e.latlng.lat, e.latlng.lng, false); direccionInversa(e.latlng.lat, e.latlng.lng); });
  }
  if (pinEd) { mapaEd.removeLayer(pinEd); pinEd = null; }
  ubic = null;
  setTimeout(() => {
    mapaEd.invalidateSize();
    if (r) ponerUbicacion(r.lat, r.lng);
    else mapaEd.setView(mapa.getCenter(), Math.min(mapa.getZoom(), 15));
  }, 60);
  $("#ed-buscar").value = "";
}

// Búsqueda de direcciones con Nominatim (OpenStreetMap)
async function nominatim(params) {
  const u = new URL("https://nominatim.openstreetmap.org/" + params.ruta);
  Object.entries({ format: "jsonv2", "accept-language": "es", ...params.q }).forEach(([k, v]) => u.searchParams.set(k, v));
  const res = await fetch(u);
  if (!res.ok) throw new Error("nominatim");
  return res.json();
}
async function buscarDireccion() {
  const q = $("#ed-buscar").value.trim();
  if (!q) return;
  const ul = $("#ed-resultados");
  ul.hidden = false;
  ul.innerHTML = `<li class="tenue">Buscando…</li>`;
  try {
    const c = mapaEd.getCenter();
    const res = await nominatim({ ruta: "search", q: { q, limit: 6, viewbox: `${c.lng - 1},${c.lat + 1},${c.lng + 1},${c.lat - 1}` } });
    ul.innerHTML = res.length
      ? res.map((x, i) => `<li data-i="${i}">${esc(x.display_name)}</li>`).join("")
      : `<li class="tenue">Sin resultados. Prueba con calle y municipio, o marca el sitio en el mapa.</li>`;
    ul.onclick = (e) => {
      const li = e.target.closest("li[data-i]");
      if (!li) return;
      const x = res[+li.dataset.i];
      ponerUbicacion(+x.lat, +x.lon);
      const f = $("#f-rest");
      f.direccion.value = x.display_name.split(",").slice(0, 4).join(",").trim();
      if (!f.nombre.value && x.name) f.nombre.value = x.name;
      ul.hidden = true;
    };
  } catch {
    ul.innerHTML = `<li class="tenue">No se pudo buscar ahora. Marca el sitio en el mapa.</li>`;
  }
}
async function direccionInversa(lat, lng) {
  try {
    const x = await nominatim({ ruta: "reverse", q: { lat, lon: lng, zoom: 18 } });
    if (x?.display_name) $("#f-rest").direccion.value = x.display_name.split(",").slice(0, 4).join(",").trim();
  } catch {}
}
$("#b-buscar-dir").addEventListener("click", buscarDireccion);
$("#ed-buscar").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); buscarDireccion(); } });
$("#b-mi-ubic").addEventListener("click", () => estoyAqui());
$("#b-aqui").addEventListener("click", () => { abrirEditor(null); estoyAqui(); });

/* ---------- "Estoy aquí": ubicación + locales de alrededor ---------- */
function obtenerPosicion() {
  return new Promise((ok, mal) => {
    if (!navigator.geolocation) return mal({ code: -1 });
    navigator.geolocation.getCurrentPosition(ok, mal, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });
}

async function estoyAqui() {
  const ul = $("#ed-resultados");
  ul.hidden = false;
  ul.onclick = null;
  ul.innerHTML = `<li class="tenue">📍 Buscando dónde estás…</li>`;
  let p;
  try {
    p = await obtenerPosicion();
  } catch (e) {
    ul.innerHTML = `<li class="tenue">${
      e.code === 1
        ? "No has dado permiso de ubicación. Actívalo en el candado de la barra de direcciones (o en Ajustes del móvil) y vuelve a pulsar."
        : "No se pudo obtener tu ubicación. Busca la dirección o marca el sitio en el mapa."
    }</li>`;
    return;
  }
  const lat = p.coords.latitude, lng = p.coords.longitude, prec = Math.round(p.coords.accuracy);
  miPosicion = { lat, lng };
  pintarMiPosicion(lat, lng, prec);
  ponerUbicacion(lat, lng);
  direccionInversa(lat, lng);
  ul.innerHTML = `<li class="tenue">Buscando restaurantes a tu alrededor…</li>`;

  let locales = [], fallo = false;
  try {
    locales = await localesCercanos(lat, lng, Math.min(Math.max(prec + 40, 80), 250));
    if (!locales.length) locales = await localesCercanos(lat, lng, 500); // amplía si no hay nada
  } catch { fallo = true; }
  const f = $("#f-rest");
  const cab = `<li class="tenue pequeno cab-res">Precisión del GPS: ±${prec} m. ¿En cuál estás?</li>`;
  const otro = `<li data-otro="1"><strong>Ninguno de estos</strong> · escribo el nombre yo (ya tienes la ubicación puesta)</li>`;
  ul.innerHTML = cab + locales.map((x, i) => {
    const ya = guardadoCerca(x);
    return `<li data-i="${i}"><strong>${esc(x.nombre)}</strong>
      <span class="tenue"> · ${fmtKm(x.dist / 1000)}${x.cocina ? " · " + esc(x.cocina) : ""}</span>
      ${ya ? `<span class="estado aprobado">Ya guardado</span>` : ""}</li>`;
  }).join("") + otro;
  if (!locales.length) ul.innerHTML = `<li class="tenue pequeno cab-res">${fallo
    ? "No he podido consultar los locales de la zona ahora mismo."
    : `No encuentro locales con nombre a menos de 500 m (GPS ±${prec} m).`} La ubicación ya está puesta: escribe el nombre.</li>`;
  ul.onclick = (e) => {
    const li = e.target.closest("li[data-i], li[data-otro]");
    if (!li) return;
    ul.hidden = true;
    if (li.dataset.otro) { f.nombre.focus(); return; }
    const x = locales[+li.dataset.i];
    const ya = guardadoCerca(x);
    if (ya) { $("#d-editar").close(); abrirFicha(ya.id); return; }
    ponerUbicacion(x.lat, x.lng);
    f.nombre.value = x.nombre;
    if (x.cocina) f.cocina.value = x.cocina;
    if (x.contacto) f.contacto.value = x.contacto;
    if (x.telefono) f.telefono.value = x.telefono;
    if (x.direccion) f.direccion.value = x.direccion;
    else direccionInversa(x.lat, x.lng);
  };
}

// Restaurante ya guardado a menos de 40 m con nombre parecido
function guardadoCerca(x) {
  const n = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
  return restaurantes.find((r) => distanciaKm(r, x) < 0.04 && (n(r.nombre).includes(n(x.nombre)) || n(x.nombre).includes(n(r.nombre))));
}

const COCINAS = {
  spanish: "Española", tapas: "Tapas", mediterranean: "Mediterránea", seafood: "Marisco", fish: "Pescado",
  italian: "Italiana", pizza: "Pizzería", japanese: "Japonesa", sushi: "Sushi", chinese: "China", asian: "Asiática",
  indian: "India", thai: "Tailandesa", mexican: "Mexicana", american: "Americana", burger: "Hamburguesas",
  steak_house: "Carnes", grill: "Brasa", french: "Francesa", greek: "Griega", turkish: "Turca", kebab: "Kebab",
  lebanese: "Libanesa", moroccan: "Marroquí", argentinian: "Argentina", peruvian: "Peruana", vegetarian: "Vegetariana",
  vegan: "Vegana", regional: "Regional", andalusian: "Andaluza", basque: "Vasca", galician: "Gallega",
  coffee_shop: "Cafetería", breakfast: "Desayunos", ice_cream: "Heladería", sandwich: "Bocadillos", chicken: "Pollo",
};
const TIPOS = { cafe: "Cafetería", bar: "Bar", pub: "Pub", fast_food: "Comida rápida", ice_cream: "Heladería", biergarten: "Cervecería" };

// Locales alrededor: primero Nominatim (rápido y estable); si no da nada, Overpass.
async function localesCercanos(lat, lng, radio) {
  try {
    return await localesNominatim(lat, lng, radio);
  } catch {
    return localesOverpass(lat, lng, radio);
  }
}

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function localesNominatim(lat, lng, radio) {
  const dLat = radio / 111320, dLng = radio / (111320 * Math.cos((lat * Math.PI) / 180));
  const vista = new Map();
  let algunoOk = false;
  for (const [i, tipo] of ["restaurant", "bar", "cafe"].entries()) {
    if (i) await espera(1100); // política de uso de Nominatim: 1 petición por segundo
    try {
      const res = await nominatim({
        ruta: "search",
        q: { q: tipo, viewbox: `${lng - dLng},${lat + dLat},${lng + dLng},${lat - dLat}`, bounded: 1, limit: 40, extratags: 1, addressdetails: 1 },
      });
      algunoOk = true;
      for (const x of res) {
        if (!x.name || vista.has(x.osm_type + x.osm_id)) continue;
        const t = x.extratags || {}, a = x.address || {};
        const la = +x.lat, lo = +x.lon;
        const d = distanciaKm({ lat, lng }, { lat: la, lng: lo }) * 1000;
        if (d > radio * 1.3) continue;
        vista.set(x.osm_type + x.osm_id, {
          nombre: x.name, lat: la, lng: lo,
          cocina: cocinaDe(t.cuisine, x.type),
          contacto: t.website || t["contact:website"] || "",
          telefono: (t.phone || t["contact:phone"] || "").split(";")[0].trim().slice(0, 30),
          direccion: [[a.road, a.house_number].filter(Boolean).join(", "), a.city || a.town || a.village].filter(Boolean).join(", "),
          dist: d,
        });
      }
    } catch {}
  }
  if (!algunoOk) throw new Error("nominatim");
  return [...vista.values()].sort((a, b) => a.dist - b.dist).slice(0, 15);
}
function cocinaDe(cuisine, amenity) {
  return (cuisine || "").split(/[;,]/).map((c) => COCINAS[c.trim()] || "").filter(Boolean)[0] || TIPOS[amenity] || "";
}

async function localesOverpass(lat, lng, radio) {
  const q =`[out:json][timeout:12];nwr(around:${radio},${lat},${lng})["amenity"~"^(restaurant|cafe|bar|pub|fast_food|ice_cream|biergarten|food_court)$"]["name"];out center tags 40;`;
  const servidores = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
  let datos = null;
  for (const s of servidores) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(s, { method: "POST", body: new URLSearchParams({ data: q }), signal: ctrl.signal });
      clearTimeout(t);
      if (r.ok) { datos = await r.json(); break; }
    } catch {}
  }
  if (!datos) throw new Error("overpass");
  return datos.elements.map((el) => {
    const t = el.tags || {};
    const la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon;
    const coc = cocinaDe(t.cuisine, t.amenity);
    const calle = [t["addr:street"], t["addr:housenumber"]].filter(Boolean).join(", ");
    return {
      nombre: t.name,
      lat: la, lng: lo,
      cocina: coc,
      contacto: t.website || t["contact:website"] || "",
      telefono: (t.phone || t["contact:phone"] || "").split(";")[0].trim().slice(0, 30),
      direccion: [calle, t["addr:city"]].filter(Boolean).join(", "),
      dist: distanciaKm({ lat, lng }, { lat: la, lng: lo }) * 1000,
    };
  }).filter((x) => x.lat != null).sort((a, b) => a.dist - b.dist).slice(0, 12);
}

/* ---------- Mi posición en el mapa principal ---------- */
let miPunto = null, miCirculo = null;
function pintarMiPosicion(lat, lng, prec) {
  if (!mapa) return;
  if (!miPunto) {
    miCirculo = L.circle([lat, lng], { radius: prec || 30, color: "#1a73e8", weight: 1, fillOpacity: .12 }).addTo(mapa);
    miPunto = L.circleMarker([lat, lng], { radius: 7, color: "#fff", weight: 2, fillColor: "#1a73e8", fillOpacity: 1 }).addTo(mapa).bindTooltip("Estás aquí");
  } else {
    miPunto.setLatLng([lat, lng]);
    miCirculo.setLatLng([lat, lng]).setRadius(prec || 30);
  }
}
$("#b-centrar").addEventListener("click", async () => {
  try {
    const p = await obtenerPosicion();
    miPosicion = { lat: p.coords.latitude, lng: p.coords.longitude };
    pintarMiPosicion(miPosicion.lat, miPosicion.lng, p.coords.accuracy);
    mapa.setView([miPosicion.lat, miPosicion.lng], 16);
    pintar();
  } catch (e) {
    toast(e.code === 1 ? "Activa el permiso de ubicación para este sitio." : "No se pudo obtener tu ubicación.");
  }
});

$("#f-rest").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const err = $("#ed-error");
  err.hidden = true;
  const nombre = f.nombre.value.trim();
  if (!nombre) { err.textContent = "Ponle nombre."; err.hidden = false; return; }
  if (!ubic) { err.textContent = "Falta la ubicación: busca la dirección o pulsa en el mapa."; err.hidden = false; return; }
  const datos = {
    nombre,
    direccion: f.direccion.value.trim(),
    cocina: f.cocina.value.trim(),
    precio: +f.precio.value,
    contacto: f.contacto.value.trim(),
    telefono: f.telefono.value.trim().slice(0, 30),
    lat: ubic.lat,
    lng: ubic.lng,
  };
  const btn = $("#b-guardar");
  btn.disabled = true;
  try {
    if (editando) {
      await updateDoc(doc(db, "restaurantes", editando.id), datos);
      toast("Cambios guardados.");
    } else {
      const val = {};
      if (yaIdo && estrellasEd.valor()) val[yo.uid] = { nota: estrellasEd.valor(), nombre: miNombre(), fecha: serverTimestamp() };
      const quieroIr = yaIdo ? {} : { [yo.uid]: { nombre: miNombre(), fecha: serverTimestamp() } };
      const texto = f.comentario.value.trim();
      const fotos = [...f.fotos.files];
      const ref = await addDoc(collection(db, "restaurantes"), {
        ...datos,
        autorUid: yo.uid,
        autorNombre: yo.displayName || yo.email.split("@")[0],
        creado: serverTimestamp(),
        valoraciones: val,
        quieroIr,
      });
      mapa.setView([ubic.lat, ubic.lng], 16);
      toast(yaIdo ? "Restaurante añadido." : "Añadido a tu lista de «Quiero ir».");
      seleccionado = ref.id;
      if (texto) publicarComentario(ref.id, texto).catch(() => toast("No se pudo guardar el comentario."));
      if (fotos.length) subirFotos(ref.id, fotos);
    }
    $("#d-editar").close();
  } catch (e) {
    err.textContent = "No se pudo guardar. Revisa los datos e inténtalo de nuevo.";
    err.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

/* ---------- Administración ---------- */
let usuarios = [];
$("#b-admin").addEventListener("click", () => { pintarAdmin(); $("#d-admin").showModal(); });

function pintarAdmin() {
  const orden = { pendiente: 0, aprobado: 1, rechazado: 2 };
  const l = [...usuarios].sort((a, b) => orden[a.estado] - orden[b.estado] || (b.creado?.seconds || 0) - (a.creado?.seconds || 0));
  $("#admin-lista").innerHTML = l.length
    ? l.map((u) => `
      <div class="solicitud" data-id="${u.id}">
        <div class="datos"><strong>${esc(u.nombre)}${u.id === yo.uid ? " (tú)" : ""}</strong>
          <span class="tenue pequeno">${esc(u.email)}</span>
          <span class="estado ${u.estado}">${{ pendiente: "Pendiente", aprobado: "Con acceso", rechazado: "Rechazado" }[u.estado] || esc(u.estado)}</span>
        </div>
        ${u.id === yo.uid ? "" : `<div class="fila">
          ${u.estado !== "aprobado" ? `<button class="btn pequeno ok" data-accion="aprobado">Dar acceso</button>` : ""}
          ${u.estado === "pendiente" ? `<button class="btn pequeno peligro" data-accion="rechazado">Rechazar</button>` : ""}
          ${u.estado === "aprobado" ? `<button class="btn pequeno peligro" data-accion="rechazado">Quitar acceso</button>` : ""}
        </div>`}
      </div>`).join("")
    : `<p class="vacio">No hay solicitudes todavía.</p>`;
}
$("#admin-lista").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-accion]");
  if (!b) return;
  const id = b.closest(".solicitud").dataset.id;
  b.disabled = true;
  try {
    await updateDoc(doc(db, "usuarios", id), { estado: b.dataset.accion });
    toast(b.dataset.accion === "aprobado" ? "Acceso concedido." : "Hecho.");
  } catch { toast("No se pudo cambiar."); b.disabled = false; }
});

/* ---------- Cerrar diálogos ---------- */
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-cerrar]")) e.target.closest("dialog")?.close();
});
$$("dialog").forEach((d) => d.addEventListener("click", (e) => { if (e.target === d) d.close(); }));
