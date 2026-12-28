# 13. `ssh_key`: guardar una ruta sin leer el secreto

Nota de #68 (ADR 0014, issue #27). Cómo una identidad puede fijar su llave SSH sin que zwt abra el archivo.

## 1. La config guarda una ruta, nunca el contenido

`ssh_key` es opcional en `[[identity]]`. El Schema exige texto no vacío, y como todo `Text` de `src/services/Config.ts`, rechaza lo que parece un secreto:

```ts
const SshKey = Text.check(Schema.makeFilter((value: string) => value.length > 0 ? true : "must not be empty"))
```

`looksLikeToken` incluye el patrón de una llave privada PEM (`-----BEGIN ... PRIVATE KEY-----`). Si alguien pega la llave en vez de la ruta, `config check` falla.

zwt nunca abre, hace `stat`, lee ni copia el archivo de la llave (ADR 0014). Si la ruta no existe, es problema de git al hacer fetch o push.

## 2. `core.sshCommand` y quoting POSIX

git ejecuta `core.sshCommand` a través de un shell. Una ruta con espacios o comillas rompería el comando si se pegara tal cual. `src/ssh-command.ts`:

```ts
export const posixQuote = (value: string): string => `'${value.replaceAll("'", String.raw`'\''`)}'`

export const sshCommand = (expandedPath: string): string =>
  `ssh -i ${posixQuote(expandedPath)} -o IdentitiesOnly=yes`
```

Las comillas simples protegen todo salvo la propia comilla simple, que se cierra, se escapa y se vuelve a abrir. `IdentitiesOnly=yes` evita que el agente ofrezca otra llave antes que la indicada. `~` se expande con la misma regla que las otras rutas de zwt.

## 3. Escribir solo en el worktree y verificar el origen

`zwt new` y `zwt identity set` escriben `core.sshCommand` con `git config --worktree`, igual que `user.email` (ADR 0002). Una identidad sin `ssh_key` no toca `core.sshCommand`: ni lo pone ni lo borra.

`identity set` no confía en que la escritura funcionó. Relee el valor y su origen:

```ts
const sshFromWorktree = sshOriginFile.includes("config.worktree")
if (gotSsh !== expectedSsh || sshOriginValue !== expectedSsh || !sshFromWorktree) {
```

El valor puede coincidir y aun así venir de la config global. Por eso también se revisa que el origen sea `config.worktree`. `doctor` e `identity check` comparan el `core.sshCommand` efectivo con el esperado y siguen las reglas de advertencia del main checkout (ADR 0003 y 0005).

## Para practicar

1. Calcula a mano `posixQuote` para una ruta con un espacio y para una con una comilla simple.
2. Configura una identidad sin `ssh_key` y revisa que `core.sshCommand` quede como estaba.
3. Explica por qué verificar el origen importa aunque el valor sea el esperado.
