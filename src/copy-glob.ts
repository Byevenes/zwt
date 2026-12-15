const reject = (reason: string, pattern: string) => `${reason}: ${JSON.stringify(pattern)}`

/** Relative glob for `copy_files`. `*` and `?` apply inside one path segment. */
export const copyPatternIssue = (value: string): string | undefined => {
  if (value.length === 0) {return "must not be empty"}
  if (value.startsWith("/") || value.startsWith("~")) {return reject("rejects an absolute path or ~", value)}
  if (value.includes("\\")) {return reject("rejects a backslash", value)}
  if (value.split("/").includes("..")) {return reject("rejects ..", value)}
  if (value.includes("**")) {return reject("rejects **", value)}
  if (value === ".git" || value.startsWith(".git/")) {return reject("rejects .git", value)}
  return undefined
}

const unsafeSegment = (segment: string) =>
  segment.length === 0 || segment === "." || segment === ".." || segment === ".git"

/**
 * Join `relative` onto `root` when the relative path cannot leave that root.
 * Undefined for an absolute path, a backslash, a `.` or `..` segment, or a `.git` segment.
 */
export const containedJoin = (root: string, relative: string): string | undefined => {
  if (relative.length === 0 || relative.startsWith("/") || relative.includes("\\") || relative.includes("\0")) {
    return undefined
  }
  const segments = relative.split("/")
  if (segments.some(unsafeSegment)) {return undefined}
  const base = root.endsWith("/") ? root.slice(0, -1) : root
  if (base.length === 0) {return undefined}
  return `${base}/${relative}`
}

const matchSegment = (pattern: string, text: string): boolean => {
  let patternIndex = 0
  let textIndex = 0
  let star = -1
  let mark = -1
  while (textIndex < text.length) {
    const patternChar = pattern[patternIndex]
    const textChar = text[textIndex]
    if (patternChar !== undefined && (patternChar === "?" || patternChar === textChar)) {
      patternIndex++
      textIndex++
      continue
    }
    if (patternChar === "*") {
      star = patternIndex
      mark = textIndex
      patternIndex++
      continue
    }
    if (star >= 0) {
      patternIndex = star + 1
      mark++
      textIndex = mark
      continue
    }
    return false
  }
  while (pattern[patternIndex] === "*") {patternIndex++}
  return patternIndex === pattern.length
}

const matchesPattern = (pattern: string, relative: string): boolean => {
  const patternSegments = pattern.split("/")
  const pathSegments = relative.split("/")
  if (patternSegments.length !== pathSegments.length) {return false}
  return patternSegments.every((segment, index) => matchSegment(segment, pathSegments[index] ?? ""))
}

/** A file under `directory` can match some pattern. The directory itself is not a copy. */
export const directoryMayHoldCopy = (patterns: ReadonlyArray<string>, directory: string): boolean => {
  const dirSegments = directory.split("/")
  return patterns.some((pattern) => {
    const patternSegments = pattern.split("/")
    if (patternSegments.length <= dirSegments.length) {return false}
    return dirSegments.every((segment, index) => matchSegment(patternSegments[index] ?? "", segment))
  })
}

/** Files whose relative path matches a pattern and cannot leave the checkout. */
export const selectCopyFiles = (
  patterns: ReadonlyArray<string>,
  files: ReadonlyArray<string>
): ReadonlyArray<string> => {
  const chosen: Array<string> = []
  const seen = new Set<string>()
  for (const file of files) {
    if (seen.has(file) || containedJoin("/checkout", file) === undefined) {continue}
    if (!patterns.some((pattern) => matchesPattern(pattern, file))) {continue}
    seen.add(file)
    chosen.push(file)
  }
  chosen.sort()
  return chosen
}
