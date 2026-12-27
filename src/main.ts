#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Console, Effect, Layer, Queue, Terminal } from "effect"
import type { Cause } from "effect"
import { run } from "./cli.ts"
import { isZwtError, render } from "./errors.ts"

let wizardCancelled = false

const markWizardCancelled = Effect.sync(() => {
  wizardCancelled = true
})

const wizardCancelLayer = Layer.effect(
  Terminal.Terminal,
  Effect.gen(function*() {
    const inner = yield* Terminal.Terminal
    return Terminal.make({
      columns: inner.columns,
      rows: inner.rows,
      size: inner.size,
      display: inner.display,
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

run.pipe(
  Effect.catchIf(isZwtError, (error) =>
    Console.error(render(error)).pipe(Effect.andThen(Effect.sync(() => {
      process.exitCode = 1
    })))),
  Effect.tap(() =>
    Effect.sync(() => {
      if (wizardCancelled) {process.exitCode = 1}
    })),
  Effect.provide(wizardCancelLayer.pipe(Layer.provideMerge(BunServices.layer))),
  BunRuntime.runMain
)
