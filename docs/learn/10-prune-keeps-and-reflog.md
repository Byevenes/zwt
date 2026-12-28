# 10. `prune` seguro: razones para no borrar y el reflog

Nota de #66 (ADR 0009). Cómo `zwt prune --merged` decide qué worktree se puede borrar sin perder trabajo.

## 1. Razones como tupla cerrada

`src/commands/worktrees.ts` declara todas las razones por las que un worktree se queda:

```ts
export const keepReasons = ["external", "current", "missing", "locked", "detached", "dirty", "unmerged", "new"] as const
```

Cada worktree que no se borra sale con una de estas razones. Eso hace que la salida explique la decisión, y que un test pueda afirmar la razón exacta en vez de solo "no se borró".

## 2. Solo lo que administra zwt

Antes de mirar el estado, `pruneMerged` compara la ruta (canónica, nota 09) con la carpeta administrada:

```ts
const folder = canonicalPath(managedFolder({ config, repo, home: options.home }))
...
if (!isStrictlyInside(canonicalPath(path), folder)) {
  items.push(keptItem(worktree, "external"))
  continue
}
```

Un worktree creado a mano en otra carpeta queda como `external`. `zwt rm` no cambia: si nombras un slug, la decisión es tuya.

## 3. "Merged" no basta: la rama recién creada también está merged

Una rama que `zwt new` acaba de crear apunta al mismo commit que la base, así que `merge-base --is-ancestor` dice que está merged. Borrarla sería borrar trabajo que ni empezó. `branchIsNew` lo distingue con el reflog:

```ts
const oldest = yield* git.oldestReflog(branch, repo)
const tip = yield* git.commitOf(branch, repo)
if (Option.isSome(oldest)) {return Option.isSome(tip) && oldest.value === tip.value}
const baseTip = yield* git.commitOf(base, repo)
return Option.isSome(tip) && Option.isSome(baseTip) && tip.value === baseTip.value
```

- Si la rama tiene reflog, la entrada más antigua es el commit donde nació. Si la punta sigue ahí, no tuvo commits propios: `new`.
- Si no hay reflog (por ejemplo, expiró), cae a comparar con la punta de la base.

Trade-off: el fallback es conservador en un sentido y no en otro. Una rama sin reflog que se creó desde la base y nunca avanzó se conserva, pero una rama sin reflog que volvió a la punta de la base también se vería como `new`. Se prefiere conservar de más.

## 4. Carpetas intermedias

Con slug anidado, borrar `feat/login` puede dejar `feat/` vacía. `dropEmptyRepoFolder` sube desde el padre del worktree borrado hasta `<worktrees_dir>/<repo>` y borra solo carpetas vacías, nunca algo fuera de esa carpeta.

## Para practicar

1. Crea un worktree con `zwt new` y corre `zwt prune --merged`. Verifica que sale `new`.
2. Haz un commit en ese worktree, fusiónalo a la base y repite. ¿Qué cambió en `branchIsNew`?
3. Agrega una razón a `keepReasons` y busca qué `switch` o render deja de cubrirla.
