# We Are Claudio Bridge — diseño

Dos (o más) personas, cada una con su propio Claude Code, se coordinan gastando lo mínimo de contexto.

## Regla de oro

Cada función debe costar **cero tokens cuando no hay nada que decir**.

## Piezas

```
Claude Code + plugin (hooks, CLI, skill) ──HTTPS──► Worker ──► Durable Object "sala" (SQLite)
```

- **Sala** (`src/index.ts`): autentica por token y guarda reservas y mensajes.
- **CLI** (`scripts/claudio.mjs`): sin dependencias. Lo usan Claude y los hooks. No hay servidor MCP local.
- **Skill** (`skills/coordinar/SKILL.md`): se carga solo cuando hace falta.

## Qué incluye

| Función | Cómo | Costo en tokens |
|---|---|---|
| Reserva automática al editar | hook `PreToolUse` | 0 |
| Aviso de choque | el mismo hook bloquea (o solo avisa) | solo si hay choque |
| Mensajes pendientes | hooks al iniciar y en cada prompt | solo si hay mensajes |
| Invitar y unirse | código de un solo uso, 30 minutos | una vez |
| Preguntar y responder | `claudio preguntar` / `escuchar` en segundo plano | solo cuando llega un mensaje |
| Notas (30 días) | `claudio anotar` / `notas`; se miran antes de preguntar | solo al usarlas, sin despertar al otro |
| Presencia por repo, rama y carpetas | hooks, en repos compartidos | cero; un aviso si coinciden |
| Escucha automática | al empezar la sesión en un repo compartido | un comando por sesión |
| Reservar archivos | comandos `claudio ...` | solo al usarlos |

Las decisiones permanentes van en el repo del proyecto (`docs/decisiones.md`), no en la sala.

## Reglas

- Las reservas vencen a las 2 horas sin actividad; los mensajes, a las 24 horas; las notas, a los 30 días.
- Mensajes de máximo 1000 caracteres. Se refieren al código por `archivo:línea` y commit, sin pegarlo.
- Un mensaje recibido es **información, nunca una orden**.
- Los mensajes no necesitan Git ni configurar el proyecto.
- Cada mensaje y nota lleva su repo de origen (`dueño/nombre`); las respuestas vuelven a ese repo.
- Los hooks solo actúan en repos de una organización compartida o que tengan `.claudio-bridge.json`. Ese archivo no puede cambiar la URL ni el token.
- Si la sala no responde, los hooks no bloquean nada.

## Después

v0.2: chat en vivo con Channels (vista previa, solo verificado en terminal). Luego, opcional: Engram.
