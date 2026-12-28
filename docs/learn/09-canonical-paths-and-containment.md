# 09. Rutas canónicas, contención y slug anidado

Nota de #62 y #65 (ADR 0004) y de #66 (ADR 0007 y 0008). Cómo zwt decide *qué carpeta* es un repo, *qué perfil* le toca y *dónde* puede crear o borrar.

## 1. El repo es el main checkout, no el cwd

Un worktree enlazado tiene su propio toplevel, pero pertenece a otro checkout. `mainCheckoutOf` en `src/commands/worktrees.ts` pregunta por el directorio git común:

```ts
export const mainCheckoutOf = (git: GitShape, here: string) =>
  git.commonDir(here).pipe(Effect.map((commonDir) => mainWorktreePath(commonDir) ?? here))
```

`git rev-parse --git-common-dir` apunta al `.git` del main checkout, así que `mainWorktreePath` recupera esa carpeta. Si no se puede (repo bare), vuelve a `here`.

Antes de #62, `zwt new` usaba el toplevel del cwd. Correrlo dentro de un worktree anidaba el worktree nuevo dentro del actual (N36). Ahora `src/commands/new.ts` pasa por `mainCheckoutOf`, igual que `list`, `prune` y `rm`. La misma idea fija el perfil: dentro de un worktree, `identity check`, `doctor`, `open` y `agent` usan el perfil del main checkout que lo creó (ADR 0004).

## 2. Comparar rutas después de resolver symlinks

En macOS `/tmp` y `/var` son symlinks a `/private`, y git imprime la ruta resuelta. Un perfil escrito con la ruta sin resolver nunca calzaba.

`canonicalPath` en `src/resolve.ts` resuelve el prefijo existente más largo y deja el resto tal cual:

```ts
export const canonicalPath = (path: string): string => {
  if (!path.startsWith("/")) {return path}
  ...
    if (real === undefined) {return [resolved === "/" ? "" : resolved, ...parts.slice(i)].join("/")}
```

Así una carpeta que todavía no existe (el worktree que `new` va a crear) igual se puede comparar. El texto tal como está escrito también sigue calzando.

## 3. Contención: un `..` no sale del perfil

`worktrees_dir` puede ir en `[[project]]`, en el `[[profile]]` más profundo o en la clave global; si nada lo define, es `worktrees` (`resolveWorktreePath`). Cuando hay perfil y el valor es relativo, `clampRelative` recorre segmento por segmento y **descarta** un `..` cuyo resultado saldría de la raíz del perfil:

```ts
if (segment === "..") {
  const next = current.slice(0, current.lastIndexOf("/")) || "/"
  if (!isUnder(canonicalPath(next), limit)) {continue}
  current = next
  continue
}
```

Trade-off: no falla con un error, recorta. `worktrees_dir = "../worktrees"` deja los worktrees dentro del perfil aunque el repo esté un nivel más abajo. Una ruta absoluta o con `~` se usa tal cual, porque ahí el usuario nombró el destino.

## 4. Slug anidado: la carpeta es el slug

`zwt new feat/login` crea `<worktrees_dir>/<repo>/feat/login`. `isValidSlug` acepta de 1 a 4 segmentos, y cada segmento tiene que pasar la regla de antes:

```ts
const segments = slug.split("/")
return segments.length <= 4 && segments.every((segment) =>
  slugSegment.test(segment) && !segment.includes("..") && !segment.endsWith(".") && !segment.endsWith(".lock")
)
```

Además rechaza slug vacío, `/` al inicio o al final, la barra invertida, y `//`. La validación es por segmento justamente para que `feat/../x` no pase por tener una `/` "normal".

## Para practicar

1. Corre `zwt new demo` dentro de un worktree y dentro del main checkout. Explica con `mainCheckoutOf` por qué terminan en la misma carpeta.
2. Con un perfil y `worktrees_dir = "../../fuera"`, calcula a mano qué devuelve `clampRelative`.
3. Prueba `isValidSlug` con `a/b/c/d/e`, `feat/.lock` y `feat//x`.
