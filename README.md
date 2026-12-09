# SyncBoard · Lienzo colaborativo en tiempo real
 
Programación Funcional · Unidad 4 · Reto integrador
 
**SyncBoard** es una pizarra de **lluvia de ideas**: varias personas entran a una misma sala con un código y, en tiempo real, dibujan trazos, rectángulos y notas adhesivas, los mueven, editan y eliminan, viendo los cursores de los demás sin recargar la página.
 
## Integrantes
 
| Integrante | Rama | Responsabilidad |
|---|---|---|
| Leonardo Valdivieso | `leonardo` | Configuración del proyecto, Functional Core (validaciones, reglas, reductor de salas), pruebas automatizadas, vista (HTML, CSS, dibujo en Canvas) y README |
| Derek Baque | `derek` | Servidor Node.js + WebSocket, pipeline reactivo RxJS, heartbeat y apagado ordenado; cliente WebSocket con reconexión, ack con timeout y cursores con RxJS |
 
## Arquitectura (Functional Core, Imperative Shell)
 
```
Clientes web (public/)          Canvas, herramientas, RxJS para cursores, reconexión
        ↕  HTTPS / WSS (Cloudflare Tunnel)
Servidor Node.js (src/server/server.js, connections.js)   ← Imperative Shell
        ↕  input$.next(evento)
Pipeline RxJS (src/server/pipeline.js)    filter · map · scan · groupBy · throttleTime · bufferTime
        ↕  reduceCommand(estado, comando)
Functional Core (src/core/)    validation.js · board.js · rooms.js · protocol.js  (funciones puras)
```
 
- **Núcleo funcional (`src/core`)**: funciones puras. Reciben el estado y una operación y devuelven `{ ok: true, value }` o `{ ok: false, error }`. Nunca mutan el estado recibido y no acceden a red, interfaz, reloj ni disco.
- **Periferia imperativa (`src/server`, `public/`)**: sockets, suscripciones, reloj (`Date.now()` se inyecta en el pipeline), logs, interfaz.
- **Fuente autoritativa**: el servidor ordena todas las operaciones en un único `scan` y les asigna una versión creciente por sala antes de difundirlas.
 
### Flujo reactivo del servidor
 
| Flujo | Operadores | Para qué |
|---|---|---|
| `input$` | `Subject` | Todo evento que llega por WebSocket (`join`, `leave`, `op`, `cursor`) |
| `outcomes$` | `filter → map → scan(reduceCommand) → map → share` | Estado de todas las salas; sincronización (consumidor 1) |
| `stats$` | `scan(accumulateStats)` + `auditTime` | Métricas de operaciones aceptadas, rechazadas y conflictos (consumidor 2) |
| `cursors$` | `filter → groupBy(cliente) → mergeMap(throttleTime 50 ms)` | Controla ráfagas de presencia sin tocar las ediciones |
| `metrics$` | `bufferTime(10 s) → filter → map(countByKind)` | Conteo de tráfico por tipo de evento |
 
Los cursores **no pasan por el `scan`**, así que limitarlos nunca descarta operaciones de edición confirmadas. Las suscripciones se liberan con `unsubscribe()` al apagar el servidor y al salir de la sala en el cliente.
 
### Asíncrono vs. síncrono
 
| Asíncrono (event loop, efectos) | Síncrono (núcleo puro) |
|---|---|
| Conexiones, mensajes y cierres de WebSocket | `validateOperation`, `validateRoomCode` |
| Heartbeat `ping/pong` cada 30 s | `applyOperation`, `translate`, `detectConflict` |
| Confirmación (`ack`) de cada operación con **timeout de 5 s** en el cliente (`Promise` + `setTimeout`) | `reduceCommand` (dentro del `scan`) |
| Reconexión con espera exponencial (0.5 s → 10 s) | `toSnapshot`, `countByKind`, `accumulateStats` |
| Apagado ordenado con `Promise.race` y límite de 3 s | |
 
## Instalación y ejecución
 
Requisitos: Node.js 18 o superior y Git.
 
```powershell
git clone https://github.com/leonardo2612/SyncBoard.git
cd SyncBoard
npm install
npm test        # pruebas del núcleo funcional
npm start       # http://localhost:3000
```
 
## Protocolo de eventos (JSON sobre WebSocket, ruta `/ws`)
 
**Cliente → servidor**
 
| type | Campos | Descripción |
|---|---|---|
| `join` | `room`, `name` | Entrar (o volver a entrar) a una sala |
| `op` | `opId`, `op` | Operación de edición: `add`, `move`, `update`, `delete` |
| `cursor` | `x`, `y` | Posición del puntero (presencia) |
 
Ejemplos de `op`:
```json
{ "action": "add", "element": { "id": "uuid", "type": "note", "x": 10, "y": 20, "text": "Idea", "color": "#ffd33d" } }
{ "action": "move", "id": "uuid", "dx": 30, "dy": -10, "baseVersion": 4 }
{ "action": "update", "id": "uuid", "patch": { "text": "Nuevo texto" }, "baseVersion": 4 }
{ "action": "delete", "id": "uuid", "baseVersion": 4 }
```
 
**Servidor → cliente**
 
| type | Campos | Descripción |
|---|---|---|
| `welcome` | `user`, `snapshot` | Estado vigente de la sala (al entrar o reconectarse) |
| `presence` | `users` | Lista de conectados |
| `applied` | `version`, `action`, `element` o `removedId`, `entry` | Operación aceptada y versionada (para todos en la sala) |
| `ack` | `opId`, `ok`, `version`, `conflict` o `error` | Confirmación para quien envió la operación |
| `cursor` | `clientId`, `name`, `color`, `x`, `y` | Cursor remoto (limitado con `throttleTime`) |
| `error` | `error.code`, `error.message` | Mensaje inválido, sala inválida, etc. |
 
## Política de conflictos
 
**Última modificación aceptada gana (Last Writer Wins) con detección y registro.**
 
1. Cada elemento guarda la `version` de la sala en la que cambió por última vez y quién lo cambió.
2. Cada `move`, `update` o `delete` lleva la `baseVersion` que el cliente vio.
3. Si otro usuario modificó el elemento después de esa versión, la operación **se aplica igual** (el servidor ya la ordenó), pero se marca `conflict: { overwrote, previousVersion, baseVersion }`, se registra en el historial en rojo y ambos usuarios ven un aviso.
4. Si el elemento ya fue eliminado, la operación se rechaza con el error explícito `NOT_FOUND`.
 
Es simple, determinista (todos reciben las operaciones en el mismo orden) y suficiente para una pizarra de ideas; no se requiere CRDT ni OT.
 
## Seguridad
 
- Todos los mensajes se validan en el servidor (tipo, códigos de sala `A-Z0-9` de 4 a 8 caracteres, nombres de hasta 20 caracteres, coordenadas, colores, límites de puntos y texto).
- Solo se copian los campos conocidos del elemento (no se pueden inyectar propiedades).
- `maxPayload` de 64 KB por mensaje. Los nombres y textos se muestran con `textContent` (sin HTML).
- Se usan datos ficticios; no hay credenciales en el repositorio; el túnel se cierra al terminar.
 
## Uso del túnel (Cloudflare Tunnel)
 
```powershell
winget install --id Cloudflare.cloudflared
npm start
# en otra ventana de PowerShell:
cloudflared tunnel --url http://localhost:3000
```
 
Se comparte la URL `https://xxxx.trycloudflare.com`. La interfaz y el WebSocket usan el mismo origen (`wss://xxxx.trycloudflare.com/ws`). Al terminar: `Ctrl + C` en ambas ventanas.
 
## Resultados de pruebas
 
### Automatizadas (`npm test`)
 
15 pruebas del núcleo funcional: validaciones, inmutabilidad, agregar/mover/eliminar, ids duplicados, conflicto por edición simultánea, edición de un elemento eliminado, aislamiento de salas, recuperación de estado y métricas.
 
### Colaborativas remotas
 
| # | Prueba | Dispositivos | Resultado esperado | Resultado obtenido |
|---|---|---|---|---|
| 1 | Entrar a la misma sala por el túnel desde varios dispositivos | Laptop Leonardo, laptop Derek y un celular | Todos aparecen en "Conectados" | ✅ |
| 2 | Edición simultánea (dibujar y crear notas) | 2-3 | Todos ven los cambios sin recargar | ✅ |
| 3 | Aislamiento: uno entra a otra sala | 2 salas | Los cambios no cruzan de sala | ✅ |
| 4 | Conflicto: dos editan la misma nota a la vez | 2 | Aviso rojo, historial marca "sobrescribió a…" | ✅ |
| 5 | Reconexión: botón "Simular caída" o apagar wifi | 1 | Vuelve a "En línea" y recibe el estado vigente | ✅ |
| 6 | Mensaje inválido / sala inválida | 1 | Error explícito, el servidor no se cae | ✅ |
 
Capturas en `docs/evidencias/`.
 
## Video demostrativo
 
Enlace: **(pegar aquí el enlace de YouTube/Drive, 3 a 5 minutos)**
 
## Declaración de uso de IA
 
Usamos un asistente de IA (Claude) para proponer la estructura inicial del proyecto, ejemplos de RxJS y WebSocket, la interfaz y las pruebas. Cada integrante revisó, ejecutó y adaptó el código de su parte. Verificamos los aportes con `npm test` (15 pruebas), con pruebas manuales en varios dispositivos a través del túnel (tabla anterior) y leyendo la documentación oficial de Node.js, ws, RxJS y Cloudflare Tunnel. Cada integrante puede explicar su módulo y las decisiones tomadas.
