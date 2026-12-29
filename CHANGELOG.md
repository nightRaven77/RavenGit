# Historial de Cambios (Changelog)

Todos los cambios notables de este proyecto se documentan en este archivo.

El formato se basa en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y este proyecto se adhiere a [Semantic Versioning](https://semver.org/lang/es/).

---

## [2.2.0] - 2026-12-23

### Añadido
- **Eliminación de ramas locales y cambio rápido desde el panel lateral:** eliminación de ramas locales en *Ramas* (`git branch -d` / `-D` con detección de commits sin integrar en `HEAD` o en su upstream), cambio de rama directo desde la barra lateral (botón *Cambiar*, doble clic y menú contextual) y acceso rápido *Gestionar ramas…*.
- **Sincronización guiada de rama base (`sync-pr` / `⌘⇧M`):** nuevo diálogo *Sincronizar rama base* (`SyncBaseDialog`) con atajo `⌘⇧M` / `Ctrl+Shift+M` y accesos desde la Paleta de comandos, *Herramientas* y *Ramas* para consultar el remoto, avanzar la rama base local por *fast-forward* atómico sin cambiar de rama e integrarla en la rama activa (bloqueando divergencias y registrando en `Undo`).
- **Actualización automática de ramas base en Fetch y Pull:** **Fetch** avanza automáticamente por *fast-forward* seguro las ramas locales inactivas cuyo remoto avanzó (sin tocar la rama activa ni ramas abiertas en otros worktrees) y avisa con acción directa cuando la rama base tiene commits sin integrar; **Pull** comprueba también la rama base (`main`/`master`/`develop`), la avanza por *fast-forward* y permite integrarla directamente en la rama activa (`integrate_pull_base`).

### Corregido
- **Directorio inicial en terminales externas:** corregida la apertura en el directorio del repositorio para WezTerm en macOS y unificado el lanzamiento de terminales en macOS, Linux y Windows mediante un modelo declarativo (`LaunchStyle`) en `src-tauri/src/external.rs` con pruebas multiplataforma simplificadas.

## [2.1.0] - 2026-12-01

### Añadido
- **Fetch y Pull con cambios pendientes (Stash guiado opt-in):** permite ejecutar *Confirmar Fetch y revisar Pull* aun con archivos modificados o sin seguimiento, muestra conteo de cambios pendientes con accesos de 1 clic (*Ir a Cambios*, *Abrir Stash…*, *Ir a Ramas*) y añade el flujo explícito **Guardar en Stash, integrar Pull y restaurar** (`integrate_pull_with_stash`, con inclusión de archivos sin seguimiento activada por defecto) conservando el stash a salvo si hay conflictos o merge pendiente.
- **Indicadores en vivo para comandos pesados o lentos:** canal unificado `activityEvent`, cronómetro y aviso orientativo tras 5 s en `OperationNotice`, píldora activa persistente en `StatusBar` (incluso en *Modo Simple*) y banner global con barra indeterminada (después de 400 ms) para operaciones de red, apertura, actualización, paginación, Push, ramas y worktrees.
- **Deshacer cambios ampliado y por lote:** descarte seguro de archivos sin seguimiento (*untracked*), restauración de archivos eliminados y restauración múltiple seleccionada con respaldo atómico y opción de rehacer.
- **Gestión de exclusiones (`.gitignore` y `.git/info/exclude`):** diálogo con sugerencias de patrón (archivo, extensión, carpeta o personalizado), detección de archivos rastreados y opción de retirar del índice (`git rm --cached`).
- **Ignorar localmente (`git update-index --assume-unchanged`):** marcado individual de archivos rastreados y sección desplegable en *Cambios* para listar y restaurar el seguimiento normal.
- **Inicialización de carpetas existentes y apertura directa:** modo *Carpeta existente* en *Nuevo repositorio* y acceso directo *Inicializar repositorio aquí…* al abrir una carpeta sin Git (`NOT_WORKTREE`).
- **Mover archivos/carpetas y repositorios completos:** traslado o renombrado interno (`git mv` / `fs::rename`) desde *Cambios* o la Paleta de comandos, y traslado completo de la carpeta de un repositorio en disco desde la Biblioteca actualizando biblioteca, confianza y pestaña abierta.
- **Sincronización opcional de etiquetas en Fetch:** casilla opt-in en *Remotos* y *Pull* para importar etiquetas remotas nuevas sin sobrescribir etiquetas locales ni hacer prune (`--no-tags` activo por defecto).
- **Incidencias / Issues opt-in y creación de ramas:** pestaña *Incidencias / Issues* en *Pull Requests e Issues* (GitHub `gh` y GitLab `glab`) con generación de nombre sugerido y creación directa de rama.
- **Mejoras progresivas de productividad en *Cambios*:** botón *Quitar todos* (`unstage_files`), filtro rápido de archivos, acceso directo *Stash…*, menú contextual completo en filas (incluyendo abrir archivo en editor o mostrar en explorador), acciones rápidas al pasar cursor/foco, vista conmutable `Lista` / `Árbol` persistida con menú contextual de carpeta y apertura de carpetas al arrastrar y soltar sobre la ventana.

### Cambiado
- **Banners unificados (`DialogBanner`) y pre-validaciones tempranas:** todos los diálogos, paneles y vistas de recuperación comparten el componente `DialogBanner` (`error`, `warning`, `notice`, `success`) con iconos semánticos, alto contraste y desplazamiento automático en errores; además se añadieron validaciones previas antes de ejecutar en **Stash** (sin commit inicial, sin cambios pendientes o solo *untracked*), **Worktrees** (sin commit inicial), **Amend**, **Etiquetas**, **Cherry-pick / Revert** (formato hexadecimal completo) y **Git LFS** (binario en `PATH`).
- **Notificaciones con auto-ocultación y modales unificados:** duración configurable (*Normal 5 s*, *Larga 9 s*, *Manual*) en *Apariencia*, barra de progreso con pausa al pasar cursor o foco (sin ocultar errores, advertencias ni progreso), pila flotante de avisos y cabeceras/cierre unificados en diálogos (incluyendo `RestoreDialog`).
- **Rediseño UX/UI del espacio de trabajo y pantalla principal:** menú **Herramientas Git** como popover flotante categorizado en 3 bloques (*Operaciones Git*, *Seguridad y rescate*, *Avanzado y Forge*) manteniendo visible el árbol de ramas; consolidación de preferencias y ayuda global en el menú superior **Ajustes y ayuda** manteniendo `Simple / Completo` en la barra superior; pantalla de bienvenida limpia sin barras deshabilitadas con lista de **Repositorios recientes y fijados**; cabecera compacta `+` en el sidebar; búsqueda avanzada (`⌘⇧F`) integrada en la barra de historial; e iconos con paleta de color semántica unificada en toda la interfaz.

## [2.0.0] - 2026-11-26

Nueva generación visual y de motor híbrido local-first para RavenGit, conservando **100 % de compatibilidad** con la biblioteca (`library-v1.json`) y preferencias (`settings-v1.json`) de `1.0.x`. Ver [notas de entrega](docs/releases/2.0.0.md).

### Añadido
- Grafo estilo **Tributary** con avatares circulares de autor, columna izquierda `Rama / Tag` redimensionable (`120–280 px`), iconos duales de sincronización local/remoto colapsando remotos coincidentes, separadores temporales (`Hoy`, `Esta semana`, `Anterior`) y selector de estilo (*Tributary* / *Compacto*) en *Apariencia*.
- Motor híbrido nativo **`gix` (gitoxide)** + Git CLI, verificador integrado de entorno (`Entorno y motor Git…`) y carga progresiva del historial con scroll infinito.
- Pestañas multi-repositorio con sesiones y bloqueos aislados, observador local en tiempo real con fila **WIP** conectada a `HEAD` y gestor completo de **Git Worktrees**.
- Búsqueda profunda en todo el historial y en código fuente (`-S` / `-G`), historial de archivo (`--follow`), **Git Blame** interactivo y comparación de rango entre dos commits (`Shift+Clic`).
- **Seguridad 2.0:** snapshots locales (manuales y automáticos con retención configurable) y ciclo **Undo / Redo** con vista previa (`⌘Z` / `⇧⌘Z`).
- **Diff visual de imágenes** (lado a lado, cortina deslizable y superposición), ajuste automático de líneas largas (`Ajustar líneas`), diferencias intra-línea, resaltado de sintaxis, minimapa, líneas de contexto configurables y preparación/descarte por línea.
- Panel integrado de **Git LFS** (estado, descarga y bloqueos) y **Submódulos Git**.
- Paleta de comandos (`⌘K`), guía interactiva de **Atajos de teclado** (`?`), **Guía rápida de RavenGit** integrada de 6 pasos, 7 temas (incluyendo tema claro *Arctic Light* y alto contraste) con 5 paletas de grafo, filtro rápido en la barra lateral, iconos SVG animados en CSS, menús contextuales y apertura en aplicaciones externas locales.
- **Modo Simple en 1 clic:** alternador persistente en barra superior y barra de estado para enfocarse en el flujo cotidiano sin herramientas avanzadas.
- **Integración opt-in de Pull Requests / Merge Requests (GitHub y GitLab):** detección local offline vía `gh` / `glab`, consulta explícita bajo demanda sin tráfico en segundo plano y badges `#PR` en ramas del grafo.
- **Manual de uso modular (`docs/manual/`):** 7 guías con capturas reales enlazadas desde el README cubriendo primeros pasos, grafo Tributary, diffs, conflictos, sincronización, Seguridad 2.0 y atajos.
- **Soporte y empaquetado Linux (`.deb` y `.AppImage`):** metadatos `bundle.linux` en `tauri.conf.json`, script `scripts/build-linux.mjs` (`npm run release:build:linux`), workflow `.github/workflows/linux-release.yml` y guía [docs/releases/LINUX.md](docs/releases/LINUX.md).
- Diálogo de autorización explícita al abrir repositorios en modo solo lectura.

### Cambiado
- Rediseño compacto de dos filas en el encabezado, agrupación de ramas por prefijo en la barra lateral y persistencia de visibilidad de columna `Autor` y ancho de `Rama / Tag` por repositorio.
- División de código (`React.lazy` + `Suspense`) en diálogos y paneles secundarios para mantener el paquete principal por debajo de 500 kB.
- Refactorización modular de `src/App.tsx`, `src/App.css` (`src/styles/*`) y `src-tauri/src/lib.rs` (`state.rs` + `commands/*`).

### Mantenimiento y CI
- Pipeline automático de CI en `.github/workflows/ci.yml` (Prettier, TypeScript/Vite, Vitest, `release:check`, `release:check:linux`, `cargo fmt`, `cargo clippy -D warnings` y `cargo test` en macOS, Windows y Linux `ubuntu-22.04`).
- Scripts `npm run format` y `npm run format:check` cubriendo el 100 % de `src/`.

## [1.0.0-beta.1] - 2026-11-10

Beta 1 de Windows x64 preparada para validación privada. No es una versión estable ni una entrega pública; la aceptación en otra máquina y la validación de macOS siguen pendientes. Consulta el [estado de la beta](docs/releases/1.0.0-beta.1.md).

### Añadido

#### Historial y Navegación
- Grafo visual e interactivo de commits en DAG paginado con identificación de ramas locales, remotas y referencias HEAD.
- Navegación ágil mediante teclado entre commits padres e hijos.
- Búsqueda en memoria de commits por autor, mensaje o hash.
- Filtros por rama activa, rama remota o historial completo.

#### Cambios y Preparación (*Staging*)
- Visualización de diferencias (*diff*) en formato unificado y dividido (*split diff*).
- Preparación selectiva de cambios a nivel de archivo individual y bloque de código (*hunk staging*).
- **Preparación múltiple:** selección por casillas y preparación en lote (*stage all / stage selected*) en una sola transacción atómica de índice.
- Detección de bloqueos de Git (index.lock) con avisos descriptivos de protección.
- Creación de commits con detección de autor, validación de mensajes y opción de amend (modificar último commit) con respaldo automático del commit reemplazado.

#### Restauración y Deshacer (*Worktree Restore & Redo*)
- Diálogo modal accesible para restaurar archivos modificados del árbol de trabajo hacia el índice.
- Copia de seguridad atómica automática en .git/ravengit-restore/ antes de cada restauración.
- Acción de **Rehacer cambios** para recuperar el estado previo modificado desde el respaldo.
- Protección estricta contra obsolescencia (STALE_RESTORE): rechazo de confirmaciones si el archivo o repositorio cambió desde la última vista previa.

#### Rebase Interactivo
- Editor visual para secuencias de 1 a 50 commits lineales.
- Acciones soportadas: pick, reword (editar mensaje), squash (combinar con commit anterior), fixup (combinar descartando mensaje) y drop (descartar commit).
- Reordenamiento visual de commits en el plan interactivo.
- Generación de respaldo automático de la referencia de la rama antes de ejecutar reescrituras de historia.
- Detección de pausas por conflicto, con controles integrados para resolver y continuar o abortar limpiamente.

#### Conflictos y Operaciones Avanzadas
- Editor textual integrado de conflictos con acceso a tres versiones: Base, Local y Entrante.
- Guardado de resoluciones con respaldo automático antes de modificar el archivo en disco.
- Panel guiado de recuperación de operaciones interrumpidas para merge, rebase, cherry-pick y revert.
- Controles explícitos de **Continuar** y **Abortar** con verificación de estado del índice.

#### Stash, Ramas y Etiquetas
- Almacenamiento de cambios en Stash con opción de incluir archivos sin seguimiento (*untracked*) y conservar la preparación del índice.
- Restauración de stashes con gestión de conflictos y finalización segura.
- Creación, cambio y renombrado de ramas locales con validación de colisiones.
- Creación de etiquetas ligeras (*lightweight tags*) locales y publicación selectiva individual hacia remotos autorizados.

#### Transporte y Autenticación
- Operaciones seguras de Fetch, Pull (con integración controlada por merge) y Push.
- Rechazo de publicaciones obsoletas (STALE_PUSH) cuando el remoto ha recibido cambios divergentes concurrentes.
- Diagnóstico local de conectividad HTTPS y perfiles SSH delegados a OpenSSH, sin almacenar credenciales en texto plano.
- Exportación sanitizada del registro de actividad en formato JSON sin rutas absolutas ni secretos.

### Seguridad
- **Puerta de confianza por ruta:** exigencia de autorización explícita antes de abrir o manipular cualquier repositorio en una ruta no autorizada.
- **Serialización de escrituras:** exclusión mutua interna en el núcleo Rust para impedir ejecuciones concurrentes de comandos Git destructivos.
- **Planes de un solo uso:** tokens criptográficos SHA-256 temporales que invalidan acciones si el estado del repositorio cambia externamente.
- **Privacidad local-first:** operación 100% desconectada de red para repositorios locales, sin telemetría ni envío de datos a servidores externos.

### Accesibilidad
- Soporte para navegación completa por teclado con indicador de foco visual continuo de alto contraste.
- Diseño responsivo adaptado para operar en ventanas compactas desde 900 × 640 píxeles.
- Diálogos modales con cierre estándar mediante tecla Escape y retorno de foco al elemento de origen.
