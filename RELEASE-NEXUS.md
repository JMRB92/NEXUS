# NEXUS — Candidata a producción (NO PUBLICADA)

La rama release/nexus-v1-22-seguro contiene la versión del juego probada
con las 27 cartas, partidas de 2 a 8 participantes, revanchas, reingresos,
duelos, partida rápida y autoridad de juego independiente en Cloudflare.

## Seguridad obligatoria
- El cliente final nunca ejecuta el motor legado de Firebase RTDB.
- La web deshabilita las partidas si no existe un Worker HTTPS configurado.
- El motor de producción se publica como nexus-authority, separado del de pruebas.
- Las pruebas remotas contra el Worker deben terminar correctamente ANTES de fusionar.
- El sitio público solo incluye recursos estáticos, NO las reglas ni el motor backend.

## Publicación
1. Registrar CLOUDFLARE_API_TOKEN y CLOUDFLARE_ACCOUNT_ID en GitHub Secrets de
   JMRB92/NEXUS o en su entorno nexus-production.
2. Ejecutar el flujo authority-production.yml desde esta rama o usar la señal
   .github/NEXUS_PRODUCTION_RELEASE. Valida juegos, seguridad y navegadores reales.
3. Tras comprobación exitosa, comprobar variable pública NEXUS_AUTHORITY_URL.
4. Cambiar GitHub Pages a «GitHub Actions» si sigue en modo «Deploy from a branch».
5. Fusionar la candidata con main y verificar que Pages publicó la web segura.
6. Retirar el acceso heredado de Firebase RTDB solo tras migrar las salas antiguas;
   Firebase es un proyecto compartido y cambiar reglas antes puede romper producción.

No considerar terminado el despliegue mientras falten credenciales, prueba remota
o confirmación de publicación oficial.
