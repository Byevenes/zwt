# 15. Salida JSON versionada con Schema, y un servicio para lo instalado

Nota de #71 (`schemaVersion` en `doctor --output json`, parte de #12) y #72 (chequeo de runtime, parte de #6).

## 1. Schema también sirve para *escribir*

La nota 02 usa Schema para leer `zwt.toml`. `src/commands/doctor.ts` lo usa al revés: describe la salida JSON y la codifica antes de imprimirla.

```ts
export const DoctorRepoSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  ...
})
const encodeRepo = Schema.encodeSync(DoctorRepoSchema)
```

`schemaVersion: Schema.Literal(1)` hace que el tipo solo acepte `1`. Si alguien cambia el número sin cambiar el Schema, no compila. `DoctorAllSchema` usa la misma versión con `repos: Schema.Array(...)`; las filas no se versionan una por una.

Regla documentada: `schemaVersion` cambia solo si se quita un campo o cambia su significado. Un campo nuevo, como el chequeo `runtime` de #72, no la sube. Un lector fijado en 1 debe ignorar campos que no conoce.

Ojo con la inconsistencia: `list`, `status` y `project` llaman `version` a su campo de versión. `doctor` usa `schemaVersion`, el nombre pedido en #12.

## 2. El test decodifica con el mismo Schema

`test/doctor-json.ts` decodifica cada salida:

```ts
const decodeRepo = Schema.decodeUnknownSync(DoctorRepoSchema, { onExcessProperty: "error" })
```

`onExcessProperty: "error"` hace fallar el test si aparece un campo que el Schema no declara. Así un campo nuevo obliga a actualizar el contrato en vez de colarse. Los tests revisan `schemaVersion === 1`, el orden de las claves, y rechazan una salida sin versión o con `schemaVersion: 2`.

## 3. `RuntimeVersions`: separar "qué hay instalado" de "qué se decidió"

El chequeo `runtime` compara lo que el repo fija (`.nvmrc`, `.node-version`, `engines.node`, `global.json`, `.tool-versions`) con lo instalado. Lo instalado depende de la máquina, así que es un servicio (`src/runtime.ts`):

```ts
export class RuntimeVersions extends Context.Service<RuntimeVersions, RuntimeVersionsShape>()("zwt/RuntimeVersions") {
  static readonly live = Layer.succeed(RuntimeVersions, { versions: (runtime) => probe(runtime) })
  static readonly fake = (versions: Partial<Record<RuntimeName, string | ReadonlyArray<string>>>) => ...
}
```

Los tests unitarios entregan `RuntimeVersions.fake({ node: "20.1.0" })` y no dependen de lo que tenga CI. `src/cli.ts` agrega `RuntimeVersions.live` tanto a `liveServices` como a `dryRunServices`, porque leer versiones no escribe nada.

Detalles del probe live:

- Corre en la carpeta temporal, porque `dotnet --version` lee un `global.json` del directorio actual y falla si falta ese SDK.
- Para `dotnet` lista todos los SDK instalados (`dotnet --list-sdks`) y el chequeo es `ok` si alguno cumple el pin y su `rollForward` (por defecto `latestPatch`).
- Un probe que falla devuelve `[]`, y eso se reporta como `warn` "not installed".

## 4. Una tabla para agregar runtimes

`runtimeTable` declara cada runtime con sus archivos y su función `accepts`. Agregar un runtime es una entrada. `satisfiesRange` entiende rangos estilo npm; si no entiende una expresión (por ejemplo `lts/*`), la acepta, para no dar una advertencia falsa. Un archivo de pin que no existe no agrega chequeo, y una diferencia es `warn`: `doctor` sigue saliendo con 0.

El probe usa `Effect.callback` para envolver `execFile`, que es de estilo callback. `resume` recibe el efecto con el que termina.

## Para practicar

1. Corre `zwt doctor --output json` en un repo con `.nvmrc` y busca `schemaVersion` y el chequeo `runtime`.
2. Escribe un test con `RuntimeVersions.fake` donde `dotnet` tenga varios SDK y solo uno cumpla.
3. Agrega un campo al JSON de doctor sin tocar el Schema y mira fallar el test por `onExcessProperty`.
