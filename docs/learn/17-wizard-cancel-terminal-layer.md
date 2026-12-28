# 17. Cancelar el wizard: envolver un servicio de la plataforma

Nota de #70 (exit code del wizard). Cómo `--wizard` cancelado o con EOF pasó a salir con 1 sin cambiar el texto `Wizard cancelled.`.

## 1. El problema

El wizard usa el `Terminal` de Effect para leer. Cuando el usuario cancela o la entrada termina (por ejemplo `zwt --wizard < /dev/null`), el programa terminaba con exit 0, igual que un wizard completado. Un script no podía distinguirlos.

## 2. Decorar el Layer en vez de tocar cada prompt

`src/main.ts` reemplaza `Terminal.Terminal` por una versión que reenvía todo y marca la cancelación:

```ts
const wizardCancelLayer = Layer.effect(
  Terminal.Terminal,
  Effect.gen(function*() {
    const inner = yield* Terminal.Terminal
    return Terminal.make({
      ...
      readLine: inner.readLine.pipe(Effect.tapError(() => markWizardCancelled)),
      readInput: Effect.gen(function*() {
        const source = yield* inner.readInput
        const forwarded = yield* Queue.unbounded<Terminal.UserInput, Cause.Done>()
        yield* Effect.forkScoped(
          Queue.take(source).pipe(
            Effect.matchEffect({
              onSuccess: (item) => Queue.offer(forwarded, item),
              onFailure: () =>
                markWizardCancelled.pipe(
                  Effect.andThen(Queue.end(forwarded)),
                  Effect.andThen(Effect.interrupt)
                )
            }),
            Effect.forever
          )
        )
        return forwarded
      })
    })
  })
)
```

- `readLine` usa `tapError`: observa el error, marca y lo deja seguir.
- `readInput` crea una cola intermedia. Una fibra con scope copia cada evento; si la fuente falla (EOF), marca, cierra la cola y se interrumpe.
- `Layer.effect` construye el servicio a partir de otro: pide el `Terminal` original y entrega el decorado.

## 3. El código de salida se decide al final

```ts
Effect.tap(() =>
  Effect.sync(() => {
    if (wizardCancelled) {process.exitCode = 1}
  })),
Effect.provide(wizardCancelLayer.pipe(Layer.provideMerge(BunServices.layer))),
```

`provideMerge` entrega el `Terminal` decorado y además deja disponibles los otros servicios de `BunServices`. El flag es una variable de módulo porque el `Terminal` vive fuera del flujo de errores de los comandos. Es un costo: estado mutable global, acotado a este único caso.

Trade-off: detectar la cancelación en la capa de entrada evita cambiar cada prompt, pero depende de que cancelar se manifieste como error de lectura o fin de la cola.

## Para practicar

1. Corre `bun src/main.ts --wizard < /dev/null; echo $?` y compara con un wizard completado en una terminal.
2. Explica qué pasa si `Queue.end(forwarded)` no se llamara al llegar EOF.
3. Piensa cómo reemplazar la variable de módulo por un `Ref` en un servicio.
