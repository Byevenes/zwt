# 14. `guard install`: un hook POSIX y un slot clasificado antes de escribir

Nota de #69 (issue #13). Cómo `zwt guard install` instala un `pre-commit` local que rechaza un commit con otro email de autor.

## 1. El hook no depende de zwt

ADR 0001 dice que los hooks quedan en POSIX `sh`, sin runtime en el commit. `identityGuardHook` en `src/guard-hook.ts` genera el script con el email esperado ya escrito y citado con `posixQuote` (nota 13):

```sh
ident=$(git var GIT_AUTHOR_IDENT)
actual=${ident#*<}
actual=${actual%%>*}
```

`git var GIT_AUTHOR_IDENT` devuelve el autor efectivo, así que también detecta `-c user.email`, `GIT_AUTHOR_EMAIL` o un email heredado de la config global. Si no calza, imprime el problema y un `fix:`, y sale con 1.

## 2. Clasificar antes de escribir

El hook existente puede ser de otra herramienta. Pisarlo sería destructivo. `classifyPreCommit` devuelve una unión etiquetada:

```ts
export type PreCommitSlot =
  | { readonly _tag: "Absent" }
  | { readonly _tag: "Managed" }
  | { readonly _tag: "Foreign" }
```

`Managed` es un hook que contiene el marcador `# zwt-identity-guard`. `installGuard` decide con `Match.valueTags`:

```ts
yield* Match.valueTags(slot, {
  Foreign: () => new ForeignPreCommitHook({ hook }),
  Absent: () => Effect.void,
  Managed: () => Effect.void
})
```

- `Foreign`: error tipado, no se escribe nada.
- `Absent`: se instala.
- `Managed`: se reescribe con el email actual, así reinstalar es idempotente y toma cambios de `zwt.toml`.

`Match.valueTags` obliga a cubrir los tres casos. Es la misma idea de guardas antes de escribir de la nota 06.

## 3. "No existe" como valor, con `catchReason`

Leer el hook puede fallar porque no existe, y eso es normal:

```ts
return yield* fs.readFileString(path).pipe(
  Effect.map(Option.some),
  Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(Option.none<string>()))
)
```

Es el equivalente para el FileSystem de `catchIf` con el exit code de git (nota 05). `catchReason` mira la razón de un `PlatformError`; un error de permisos sigue subiendo.

La ruta del hook sale de `git rev-parse --git-path hooks`, así respeta `core.hooksPath`. Se escribe con el FileSystem de Effect y se deja ejecutable con `chmod 0o755`. Como pasa por ese FileSystem, `--dry-run` solo anota el plan: el integration test `test/guard.integration.test.ts` espera `would install` y exit 0.

## Para practicar

1. Instala un `pre-commit` propio y corre `zwt guard install`. Lee el error `ForeignPreCommitHook`.
2. Cambia el email en `zwt.toml`, reinstala y revisa el hook.
3. Haz un commit con `git -c user.email=otro@example.com commit` y mira el mensaje del hook.
