import { describe, expect, it } from "vitest"
import { sshCommand } from "../src/ssh-command.ts"

describe("sshCommand", () => {
  it("always quotes the key path", () => {
    expect(sshCommand("/home/jane/.ssh/id_acme")).toBe("ssh -i '/home/jane/.ssh/id_acme' -o IdentitiesOnly=yes")
  })

  it("keeps spaces in the path as one ssh argument", () => {
    expect(sshCommand("/home/jane/My Keys/id_ed25519")).toBe(
      "ssh -i '/home/jane/My Keys/id_ed25519' -o IdentitiesOnly=yes"
    )
  })

  it("escapes a single quote inside the path", () => {
    expect(sshCommand("/home/jane/o'reilly/id_acme")).toBe(
      String.raw`ssh -i '/home/jane/o'\''reilly/id_acme' -o IdentitiesOnly=yes`
    )
  })
})
