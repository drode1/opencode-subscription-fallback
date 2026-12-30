import { chmodSync, copyFileSync, mkdirSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const release = process.argv.includes("--release")
const profile = release ? "release" : "debug"
const args = ["build", ...(release ? ["--release"] : []), "--locked", "--manifest-path", join(root, "rust", "subscription-fallback-core", "Cargo.toml"), "--bin", "subscription-fallback-sidecar"]
execFileSync("cargo", args, { cwd: root, stdio: "inherit" })

const executable = process.platform === "win32" ? "subscription-fallback-sidecar.exe" : "subscription-fallback-sidecar"
const source = join(root, "rust", "subscription-fallback-core", "target", profile, executable)
const destinationDirectory = join(root, "dist", "sidecar", `${process.platform}-${process.arch}`)
const destination = join(destinationDirectory, executable)
mkdirSync(destinationDirectory, { recursive: true })
copyFileSync(source, destination)
if (process.platform !== "win32") chmodSync(destination, 0o755)
console.log(`Packaged ${destination}`)
