import { readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
let pending = Promise.resolve();
async function document(forWrite = false) {
    const dir = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
    const file = join(dir, "opencode", "opencode.json");
    const path = forWrite ? await realpath(file) : file;
    const before = await readFile(path, "utf8");
    const config = JSON.parse(before);
    const entries = config.plugins.filter(entry => typeof entry?.package === "string" &&
        /(?:^|[/@])opencode-subscription-fallback(?:\.git)?(?:[#@]|$)/.test(entry.package));
    if (entries.length !== 1)
        throw Error("No unique global subscription-fallback entry");
    return { path, before, config, entry: entries[0] };
}
export async function readConfigOrder(provider) {
    return (await document()).entry.options?.accountOrder?.[provider];
}
export function saveConfigOrder(provider, order) {
    const operation = pending.then(async () => {
        const { path, before, config, entry } = await document(true);
        const options = entry.options ??= {};
        (options.accountOrder ??= {})[provider] = order;
        if (order.length >= 2 && !options.enabledProviders?.includes(provider))
            options.enabledProviders = [...(options.enabledProviders ?? []), provider];
        const tmp = path + "." + randomUUID() + ".tmp";
        try {
            await writeFile(tmp, JSON.stringify(config, null, before.match(/\n([ \t]+)"/)?.[1] ?? 2) + "\n", { flag: "wx", mode: (await stat(path)).mode & 0o777 });
            if (await readFile(path, "utf8") !== before)
                throw Error("Configuration changed concurrently");
            await rename(tmp, path);
        }
        finally {
            await unlink(tmp).catch(() => { });
        }
    });
    pending = operation.catch(() => { });
    return operation;
}
