import { Schema } from "effect"
import { DoctorAllSchema, DoctorRepoSchema } from "../src/commands/doctor.ts"

const decodeRepo = Schema.decodeUnknownSync(DoctorRepoSchema, { onExcessProperty: "error" })
const decodeAll = Schema.decodeUnknownSync(DoctorAllSchema, { onExcessProperty: "error" })

export const doctorRepo = (text: string) => decodeRepo(JSON.parse(text))

export const doctorAll = (text: string) => decodeAll(JSON.parse(text))

export const doctorRepos = (text: string) => doctorAll(text).repos
