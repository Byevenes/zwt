# Notas de aprendizaje

Una nota por slice del MVP (#20) y por cada tramo posterior que sumó un concepto nuevo. Cada una explica la idea de Effect o de git que usó ese slice, apuntando al código real, y termina con ejercicios.

| Nota | Slice / PRs | Tema |
| --- | --- | --- |
| [01](01-services-and-layers.md) | slice 1 (#30) | servicios, Layers, `Effect.gen`, errores tipados, `--dry-run` |
| [02](02-schema-and-config.md) | slice 2 (#33) | Schema y `zwt.toml` portable |
| [03](03-prompt-and-worktree-config.md) | slice 3 (#35, #36) | Prompt y config por worktree |
| [04](04-tsrs-lint.md) | #40, #41, #55 | oxlint con tipos (tsrs) en CI |
| [05](05-exit-codes-and-option.md) | #37, #38, #42, #48 | códigos de salida de git como `Option` |
| [06](06-refusals-as-errors.md) | #43, #46, #47 | guardas antes de borrar |
| [07](07-action-log-and-tap.md) | #44 | registro de acciones, `tap`, `provideMerge` |
| [08](08-testing-with-effect-vitest.md) | todos | tests con fakes y git real, `effect/cli` |
| [09](09-canonical-paths-and-containment.md) | #62, #65, #66 | main checkout, rutas canónicas, contención y slug anidado |
| [10](10-prune-keeps-and-reflog.md) | #66 | `prune` seguro: razones para conservar y reflog |
| [11](11-bootstrap-copy-and-post-create.md) | #66, #70 | `FileCopy`, `Launch`, globs contenidos y `post_create` como argv |
| [12](12-repo-discovery.md) | #66 | descubrir repos con `Effect.sync` y `ConfiguredRepo` |
| [13](13-ssh-key-path.md) | #68 | `ssh_key`: ruta sin leer el secreto, quoting POSIX |
| [14](14-guard-hook-slot.md) | #69 | hook POSIX, slot clasificado, `catchReason` |
| [15](15-doctor-json-schema-and-runtime-service.md) | #71, #72 | JSON versionado con Schema y servicio `RuntimeVersions` |
| [16](16-property-tests.md) | #61, #62, #65, #66 | property tests con `it.prop` y generadores de Schema |
| [17](17-wizard-cancel-terminal-layer.md) | #70 | decorar `Terminal` para el exit code del wizard |

Otras páginas:

- La retro del MVP y lo posterior está en [`../retro.md`](../retro.md).
- El registro del flujo por slice está en [workflow-record.md](workflow-record.md).
- La prueba de Bombadil está en [bombadil-trial.md](bombadil-trial.md).

## Sesión guiada

Pendiente (criterio de #20): la sesión en vivo todavía no se ha hecho. La guía completa, con recorrido, preguntas, ejercicios y retro final, está en [guided-session.md](guided-session.md).

Orden corto: `src/main.ts` → `src/cli.ts` (nota 01) → `src/services/Git.ts` (notas 01, 05, 07) → `src/commands/new.ts` (notas 02, 03) → `src/commands/worktrees.ts` (notas 06, 09, 10) → `src/commands/bootstrap.ts` (nota 11) → `src/commands/doctor.ts` (nota 15) → un par de tests (notas 08 y 16). Cada parada termina con los ejercicios de su nota.
