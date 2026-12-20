# Macar

Webapp de gestión diaria de Macar Vaciados, S.L. (Agenda, Maquinaria, Pedidos y Administración).

- `index.html`: la app (HTML + CSS + JS en un solo archivo).
- `sync.js`: inicio de sesión y sincronización en tiempo real con Supabase.
- `config.js`: URL y clave pública (anon) del proyecto de Supabase.
- `supabase/schema.sql`: tablas, seguridad y tiempo real. Se ejecuta en Supabase > SQL Editor.
- `sw.js` y `manifest.webmanifest`: permiten instalarla en el iPad, el iPhone y el Dock del Mac.

Al publicar cambios, sube `VERSION` en `sw.js`.
