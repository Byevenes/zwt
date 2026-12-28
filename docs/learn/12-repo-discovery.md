# 12. Descubrir repos: recorrer el disco sin lanzar git

Nota de #66 (ADR 0011). Cómo `discover = true` en un `[[profile]]` hace que `doctor --all`, `status --all` y `sync` vean los repos bajo la raíz del perfil sin listar cada `[[project]]`.

## 1. `Effect.sync` para código síncrono que no falla

`discoverRepos` en `src/repos.ts` usa `node:fs` síncrono y lo envuelve:

```ts
export const discoverRepos = (root: string, depth: number): Effect.Effect<ReadonlyArray<string>> =>
  Effect.sync(() => {
    ...
  })
```

El tipo no tiene canal de error. Cada lectura atrapa su excepción y devuelve un valor neutro: `kindOf` y `realOf` devuelven `undefined`, `entriesOf` devuelve `[]`. Una carpeta sin permiso se salta en vez de cortar el recorrido. Trade-off: se pierde el motivo del fallo, pero descubrir es una lectura de conveniencia y un repo ilegible no debería tumbar `sync`.

## 2. Qué cuenta como repo

- Una carpeta con `.git` **directorio** es un main checkout: se agrega y no se entra.
- Una carpeta con `.git` **archivo** es un worktree enlazado: se salta y tampoco se entra.
- Carpetas ocultas y `node_modules` no se recorren.
- `visited` guarda el `realpath` de cada carpeta, así una carpeta alcanzada dos veces por symlink se recorre una sola vez.
- `discover_depth` va de 1 a 8 y por defecto es 4 (`defaultDiscoverDepth`).

No corre ningún proceso de git. La distinción directorio/archivo de `.git` basta para separar main checkouts de worktrees.

## 3. Unir fuentes con una unión etiquetada

`configuredRepos` junta `[[project]]`, las raíces de perfil que son repos y lo descubierto. El resultado es una unión con `_tag`:

```ts
export type ConfiguredRepo =
  | { readonly _tag: "Present"; readonly repo: string }
  | { readonly _tag: "Absent"; readonly path: string }
```

Un `[[project]]` cuya ruta no existe o no es repo queda como `Absent` y sale como `not-a-repo`. Antes de #66 ese caso cortaba `sync`, `doctor --all` y `status --all`. Ahora es una fila más y el resto sigue.

`remember` deduplica por `canonicalPath` (nota 09), así un repo listado en `[[project]]` y además descubierto aparece una vez.

## Para practicar

1. Arma una carpeta con dos repos y un worktree enlazado, activa `discover = true` y corre `zwt status --all`. Explica por qué el worktree no aparece como repo.
2. Cambia el `return` dentro del caso `.git` por nada y predice qué pasa con las carpetas internas de un repo.
3. Agrega un tercer `_tag` a `ConfiguredRepo` y mira qué `switch` exige cubrirlo.
