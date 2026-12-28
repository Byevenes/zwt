# 11. Bootstrap: copiar archivos y correr `post_create` con Layers

Nota de #66 (ADR 0010, relacionado con #15 y #29) y del arreglo de #70. Cómo `zwt new` deja el worktree listo sin romper `--dry-run` ni salirse de la carpeta.

## 1. Dos servicios nuevos, no código dentro del comando

El bootstrap vive en `src/commands/bootstrap.ts` y usa dos servicios:

| Servicio | Live | Dry-run |
| --- | --- | --- |
| `FileCopy` (`src/services/FileSystem.ts`) | copia, registra `copy <ruta relativa>` en el log de acciones e imprime `copied <ruta>` | anota `copy <ruta>` en `DryRunLog` e imprime `would copy <ruta>` |
| `Launch` (`src/services/Launch.ts`) | imprime el comando y lo ejecuta | solo lo anota en `DryRunLog` |

Es el mismo patrón de la nota 01: `src/cli.ts` pone `FileCopy.live` en `liveServices` y `FileCopy.dryRun` en `dryRunServices`. El comando no pregunta si está en dry-run para decidir si copia.

`applyBootstrap` sale temprano si viene `--no-bootstrap`, o si el perfil y el proyecto no definen `copy_files` ni `post_create`. Y solo corre cuando esta llamada creó el worktree: repetir `zwt new` sobre uno existente no vuelve a copiar ni a ejecutar nada.

## 2. Globs chicos a propósito

`src/copy-glob.ts` acepta `*` y `?` dentro de un segmento, y rechaza el resto en `copyPatternIssue`: ruta absoluta o `~`, la barra invertida, `..`, `**` y `.git`. `matchesPattern` exige además la misma cantidad de segmentos. Sin `**` el matcher es corto y se puede razonar; el costo es listar más patrones.

Antes de copiar, `containedJoin` es la última barrera:

```ts
export const containedJoin = (root: string, relative: string): string | undefined => {
  if (relative.length === 0 || relative.startsWith("/") || relative.includes("\\") || relative.includes("\0")) {
    return undefined
  }
  const segments = relative.split("/")
  if (segments.some(unsafeSegment)) {return undefined}
  ...
}
```

`unsafeSegment` marca vacío, `.`, `..` y `.git`. Si devuelve `undefined`, ese archivo no se copia.

## 3. Qué no se copia

`copySelected` recorre el checkout sin seguir symlinks y sin entrar a `.git`. Después salta:

- archivos rastreados por git (`git ls-files -z`), porque ya vienen en el worktree;
- destinos que ya existen (`lstat`), así que nunca sobrescribe.

La copia real (`writeCopy`) abre el origen con `O_NOFOLLOW`, escribe un temporal y lo enlaza con `link` al destino. `link` falla con `EEXIST` si el destino apareció entremedio, y en ese caso se omite en vez de pisarlo. El log de acciones guarda solo la ruta relativa, no el contenido.

## 4. `post_create` es argv, no shell

`splitCommand` en `src/resolve.ts` parte por espacios: "No quotes and no shell". Por eso `&&` o `>` dentro de una entrada no harían lo que uno espera: llegarían como argumentos literales. Desde #70, el Schema lo rechaza al cargar la config:

```ts
const postCreateShellOperators = ["&&", "||", "|", ">", "<", ";"] as const
```

El mensaje nombra el operador y el `fix:` dice separar en varias entradas o usar un script. Si un comando falla, `runPostCreate` cambia `CommandFailed` por `PostCreateFailed`, que nombra el comando y el worktree. En dry-run imprime `would run <comando>` antes de llamar a `Launch.dryRun`, que no ejecuta.

## Para practicar

1. Configura `copy_files = [".env.local"]` y corre `zwt new x --dry-run`. Revisa el plan y que no aparezca el contenido.
2. Pon `post_create = ["bun install && bun test"]` y corre `zwt config check`. Lee el error y el `fix`.
3. Explica por qué `link` + temporal es más seguro que `copyFile` directo si dos procesos crean el mismo worktree.
