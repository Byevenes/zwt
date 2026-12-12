import { Schema } from "effect"

export const word = (alphabet: readonly [string, ...Array<string>], bounds: { readonly min: number; readonly max: number }) =>
  Schema.Array(Schema.Literals(alphabet)).check(Schema.isMinLength(bounds.min), Schema.isMaxLength(bounds.max))

export const lower = ["a", "b", "c", "x", "y", "z", "0", "1", "9"] as const
export const slugChars = ["a", "B", "z", "0", "9", "_", ".", "-"] as const
export const hostile = ["a", "b", "0", "/", "\\", ".", "..", "-", "_", " ", "~", "*", "\t", "\n", "\u00e9"] as const
