/**
 * Aviso por correo de solicitudes nuevas · Restaurantes favoritos
 *
 * Se publica en script.google.com con la cuenta del administrador como «Aplicación web»
 * (Ejecutar como: Yo · Quién tiene acceso: Cualquier usuario). La app le manda el nombre y el
 * correo de quien pide acceso y este script te escribe a TI MISMO (nunca a otra dirección),
 * así que aunque alguien llamase a la dirección a mano, como mucho te llegaría un aviso de más.
 */
function doPost(e) {
  var datos = {};
  try { datos = JSON.parse((e && e.postData && e.postData.contents) || "{}"); } catch (err) {}
  var nombre = String(datos.nombre || "Alguien").slice(0, 80);
  var email = String(datos.email || "").slice(0, 120);
  var app = /^https:\/\/[\w.-]+\//.test(String(datos.app || "")) ? String(datos.app) : "https://josehino.github.io/restaurantes-favoritos/";

  // Freno contra abusos: como mucho un aviso por correo cada 10 minutos y 20 al día.
  var cache = CacheService.getScriptCache();
  var clave = "a:" + email.toLowerCase();
  if (cache.get(clave)) return respuesta("repetido");
  var hoy = "d:" + Utilities.formatDate(new Date(), "Europe/Madrid", "yyyyMMdd");
  var n = Number(cache.get(hoy) || 0);
  if (n >= 20) return respuesta("limite");
  cache.put(clave, "1", 600);
  cache.put(hoy, String(n + 1), 86400);

  var yo = Session.getEffectiveUser().getEmail();
  MailApp.sendEmail({
    to: yo,
    subject: "🍽️ " + nombre + " pide acceso a Restaurantes favoritos",
    htmlBody:
      "<p><strong>" + html(nombre) + "</strong> (" + html(email) + ") ha verificado su correo y pide acceso a la app.</p>" +
      '<p><a href="' + html(app) + '">Abrir la app</a> y pulsar <strong>Solicitudes</strong> para darle paso o rechazarlo.</p>',
    name: "Restaurantes favoritos",
  });
  return respuesta("ok");
}

function respuesta(t) {
  return ContentService.createTextOutput(t);
}
function html(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

// Para probarlo desde el editor: menú «Ejecutar» → probar (te llegará un correo de prueba).
function probar() {
  doPost({ postData: { contents: JSON.stringify({ nombre: "Prueba", email: "prueba@ejemplo.com" }) } });
}
