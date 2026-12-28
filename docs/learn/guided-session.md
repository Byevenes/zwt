# Sesión guiada de zwt

Guía para la sesión guiada que pide #20 (D5 en #16). La sesión en vivo con Brayan **todavía no se ha hecho**: esta guía deja el recorrido, las preguntas y la retro final listos para hacerla sin preparar nada más.

Duración sugerida: 60 a 75 minutos. Formato: abrir el código, leer en voz alta el fragmento citado, responder la pregunta, y solo después mirar la respuesta en la nota.

Preparación:

```sh
bun install
bun run build
```

Ten a mano un repo temporal de juguete (nunca un repo real) y una copia de `examples/zwt.toml`.

## Recorrido

| # | Parada | Archivos | Nota | Pregunta para abrir |
| --- | --- | --- | --- | --- |
| 1 | Entrada y errores | `src/main.ts`, `src/errors.ts` | [01](01-services-and-layers.md), [17](17-wizard-cancel-terminal-layer.md) | ¿Dónde se decide el exit code de un error de dominio? ¿Y el de un wizard cancelado? |
| 2 | Servicios y `--dry-run` | `src/cli.ts` (`services`), `src/services/Git.ts` | [01](01-services-and-layers.md) | ¿Qué Layers cambian entre `liveServices` y `dryRunServices`? ¿Cuáles no, y por qué? |
| 3 | Config con Schema | `src/services/Config.ts` | [02](02-schema-and-config.md) | ¿Qué reglas no puede expresar el tipo y se escriben con `Schema.makeFilter`? |
| 4 | Prompt e identidad | `src/commands/new.ts`, `src/services/Prompt.ts` | [03](03-prompt-and-worktree-config.md) | ¿Qué pasa si no hay identidad y no hay terminal? |
| 5 | Exit codes como `Option` | `src/services/Git.ts` (`fromRunner`) | [05](05-exit-codes-and-option.md) | ¿Cuándo un exit 1 es `Option.none()`, cuándo `false` y cuándo un error de dominio? |
| 6 | Guardas antes de borrar | `src/commands/worktrees.ts` | [06](06-refusals-as-errors.md), [10](10-prune-keeps-and-reflog.md) | ¿Por qué una rama recién creada aparece como merged? ¿Cómo lo detecta `branchIsNew`? |
| 7 | Registro de acciones | `src/services/ActionLog.ts`, `src/services/FileSystem.ts` | [07](07-action-log-and-tap.md) | ¿Por qué el registro vive en el Layer y no en el comando? |
| 8 | Rutas y contención | `src/resolve.ts` (`canonicalPath`, `clampRelative`, `isValidSlug`), `src/commands/worktrees.ts` (`mainCheckoutOf`) | [09](09-canonical-paths-and-containment.md) | ¿Por qué `/tmp` en macOS rompía el match de perfiles? |
| 9 | Bootstrap | `src/commands/bootstrap.ts`, `src/copy-glob.ts` | [11](11-bootstrap-copy-and-post-create.md) | ¿Qué impide que `copy_files` copie algo fuera del worktree o pise un archivo? |
| 10 | Descubrimiento | `src/repos.ts` | [12](12-repo-discovery.md) | ¿Cómo distingue un main checkout de un worktree enlazado sin correr git? |
| 11 | SSH y guard | `src/ssh-command.ts`, `src/guard-hook.ts`, `src/commands/guard.ts` | [13](13-ssh-key-path.md), [14](14-guard-hook-slot.md) | ¿Por qué zwt no revisa si la llave existe? ¿Qué pasa si ya hay un `pre-commit` ajeno? |
| 12 | JSON versionado y runtime | `src/commands/doctor.ts`, `src/runtime.ts` | [15](15-doctor-json-schema-and-runtime-service.md) | ¿Cuándo sube `schemaVersion`? ¿Por qué lo instalado es un servicio? |
| 13 | Tests | `test/dry-run.test.ts`, `test/copy-glob.properties.test.ts`, `test/doctor-json.ts` | [08](08-testing-with-effect-vitest.md), [16](16-property-tests.md) | ¿Qué prueba un fake que un integration test no, y al revés? |
| 14 | Lint | `.oxlintrc.json` | [04](04-tsrs-lint.md) | ¿Qué reglas anti-slop de Effect están activas? |

Si el tiempo alcanza solo para la mitad, prioriza 1, 2, 6, 8, 11 y 13.

## Ejercicios en vivo

Elige dos o tres. Cada uno se hace en una rama descartable del repo de juguete o del worktree, y se revierte al terminar.

1. **Layer nuevo.** Agrega un método a `GitShape` y lista qué Layers dejan de compilar (ejercicio de la nota 01).
2. **Dry-run real.** Configura `copy_files` y `post_create`, corre `zwt new demo --dry-run` y compara el plan con `zwt new demo`.
3. **Prune.** Crea un worktree, corre `zwt prune --merged` y explica la razón `new`. Haz un commit, fusiónalo y repite.
4. **Guard.** Instala un `pre-commit` propio y corre `zwt guard install`; después borra ese hook, instala el de zwt y haz un commit con otro email.
5. **Contrato JSON.** Agrega un campo a la salida JSON de `doctor` sin tocar el Schema y mira fallar el test por `onExcessProperty: "error"`.

## Retro final

Preguntas para cerrar, anotando las respuestas en [`../retro.md`](../retro.md):

1. ¿Qué concepto de Effect quedó claro y cuál sigue borroso? (servicios, Layers, Schema, errores tipados, `Option`, `Match`, tests)
2. ¿Las notas sirvieron para entender el código, o solo para recordarlo? ¿Cuál faltó o sobró?
3. ¿Qué decisión del código cambiarías hoy? (por ejemplo, `clampRelative` que recorta en vez de fallar, o la variable global del wizard)
4. Para el flujo con agentes: ¿las notas llegaron junto con su PR o después? ¿Quedó registro de revisión?
5. ¿Qué mejora entra primero a zwt y cuál al flujo de trabajo?

Al terminar la sesión, marca el criterio "Guided learning session held after the MVP" en #20 y cierra el issue si no queda nada más.
