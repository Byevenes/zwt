# 16. Property tests: afirmar una regla para muchas entradas

Nota de #61 y de los property tests que llegaron con #62, #65 y #66. Complementa la nota 08.

## 1. `it.prop`

Un test normal prueba un ejemplo. Un property test genera muchas entradas y afirma algo que debe valer para todas. En `@effect/vitest`:

```ts
it.prop("a match never leaves the checkout root and never includes .git", {
  pattern: word(atoms, { min: 1, max: 4 }),
  file: word(atoms, { min: 0, max: 4 }),
  extra: word(hostile, { min: 0, max: 6 })
}, ({ extra, file, pattern }) => {
  ...
})
```

(`test/copy-glob.properties.test.ts`)

## 2. Generadores armados con Schema

`test/arbitraries.ts` no usa otra librería: arma los generadores desde Schema.

```ts
export const word = (alphabet: readonly [string, ...Array<string>], bounds: { readonly min: number; readonly max: number }) =>
  Schema.Array(Schema.Literals(alphabet)).check(Schema.isMinLength(bounds.min), Schema.isMaxLength(bounds.max))
```

Los alfabetos incluyen piezas hostiles a propósito: `hostile` trae `/`, la barra invertida, `..`, `~`, `*`, espacios y saltos de línea. Así las entradas generadas pegan justo donde una validación de rutas suele fallar.

## 3. Qué propiedad se afirma

En el ejemplo de `copy_files`, no se afirma qué archivos se eligen, sino lo que nunca puede pasar: una ruta elegida no empieza con `/`, no tiene la barra invertida, y ningún segmento es `..`, `.git`, `.` o vacío. `containedJoin("/checkout", relative)` tiene que devolver `/checkout/<relative>`.

Archivos con property tests hoy: `cli-exit`, `copy-glob`, `exclude`, `include-if`, `real-mac-findings` y `resolve` (`*.properties.test.ts`), más `worktrees.test.ts`.

Trade-off: un property test encuentra casos que uno no escribió, pero si la propiedad es débil pasa igual. Conviene escribir la propiedad como "nunca sale de la raíz", no como "no lanza".

## Para practicar

1. Agrega `".."` a `atoms` si no estuviera y corre `bun run test test/copy-glob.properties.test.ts`.
2. Debilita `containedJoin` quitando el chequeo de `..` y mira qué propiedad falla y con qué contraejemplo.
3. Escribe una propiedad para `isValidSlug`: todo slug válido, unido a una raíz, queda dentro de esa raíz.
