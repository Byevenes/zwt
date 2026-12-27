/** POSIX single quotes so git's shell treats the path as one argument. */
export const posixQuote = (value: string): string => `'${value.replaceAll("'", String.raw`'\''`)}'`

/** `core.sshCommand` for one identity key path. The path is always quoted. The file is never read. */
export const sshCommand = (expandedPath: string): string =>
  `ssh -i ${posixQuote(expandedPath)} -o IdentitiesOnly=yes`
