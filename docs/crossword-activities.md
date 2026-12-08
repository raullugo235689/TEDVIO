# TEDVIO · Crucigrama de Farmacocinética

## Flujo docente
1. Iniciar sesión en TEDVIO.
2. Abrir Evaluar → Crucigramas.
3. Importar el archivo JSON privado de la actividad (10 a 60 conceptos; la actividad de Farmacocinética contiene 39).
4. Compartir el enlace generado con los grupos 5A y 5B.
5. Consultar resultados por actividad desde la misma pantalla.

El archivo JSON de importación contiene la clave y debe permanecer en manos del docente. No se incluye en el repositorio, en el bundle del navegador ni en la respuesta pública de los RPC.

## Flujo del alumno
- Abrir el enlace de TEDVIO.
- Capturar nombre completo y seleccionar 5A o 5B.
- Resolver el crucigrama en la cuadrícula interactiva.
- El avance se guarda automáticamente y puede reanudarse desde el mismo navegador.
- Entregar para recibir únicamente el porcentaje y el número de aciertos.

Se limita a un intento por combinación de nombre completo y grupo. El nombre y grupo son declarados por el alumno; esta versión no verifica identidad ni matrícula contra un padrón.

## Seguridad
- Las tablas de actividad e intentos tienen RLS habilitado y no conceden acceso directo a anon ni authenticated.
- El answer_key se almacena solo en la tabla protegida.
- Las funciones públicas de alumno devuelven pistas, geometría y estado del intento, nunca la clave.
- La calificación se realiza en PostgreSQL.
- Las funciones docentes comprueban auth.uid() y la propiedad de la actividad antes de devolver resultados.

## Activación
La migración debe aplicarse al proyecto Supabase antes de publicar el frontend. La migración es aditiva y usa tablas y funciones con prefijo v2_crossword_; no modifica tablas ni funciones existentes. Probar primero con un intento sintético y confirmar que una llamada anónima no puede consultar tablas ni resultados docentes.
