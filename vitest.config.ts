import { readFileSync } from "node:fs"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [
    {
      name: "zwt-raw-sh",
      load(id) {
        if (!id.endsWith(".sh")) {return null}
        return `export default ${JSON.stringify(readFileSync(id, "utf8"))}`
      }
    }
  ],
  test: { include: ["test/**/*.test.ts"], testTimeout: 20_000 }
})
