import { readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { jsoncTree, lineIndent, parseJsonc } from "./jsonc.js";
let pending = Promise.resolve();
const pluginPattern = /(?:^|[/@])opencode-subscription-fallback(?:\.git)?(?:[#@]|$)/;
async function document(forWrite = false) {
    const dir = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
    const file = join(dir, "opencode", "opencode.json");
    const path = forWrite ? await realpath(file) : file;
    const before = await readFile(path, "utf8");
    // OpenCode accepts comments and trailing commas here, so the plugin must too.
    const config = parseJsonc(before);
    const plugins = Array.isArray(config?.plugins) ? config.plugins : [];
    const indexes = plugins.flatMap((entry, index) => typeof entry?.package === "string" && pluginPattern.test(entry.package) ? [index] : []);
    if (indexes.length !== 1)
        throw Error("No unique global subscription-fallback entry");
    return { path, before, config, index: indexes[0], entry: plugins[indexes[0]] };
}
export async function readConfigOrder(provider) {
    return (await document()).entry.options?.accountOrder?.[provider];
}
// Replace only the entry's options, keeping comments and formatting elsewhere.
function updateOptions(before, index, options) {
    const tree = jsoncTree(before);
    const property = (node, key) => node?.type === "object" ? node.properties.findLast(p => p.key === key) : undefined;
    const node = property(tree, "plugins")?.value.items?.[index];
    if (node?.type !== "object")
        throw Error("No unique global subscription-fallback entry");
    const unit = before.match(/\n([ \t]+)"/)?.[1] ?? "  ";
    const render = indent => JSON.stringify(options, null, unit).replace(/\n/g, "\n" + indent);
    const existing = property(node, "options");
    if (existing) {
        const indent = lineIndent(before, existing.keyStart);
        return before.slice(0, existing.value.start) + render(indent) + before.slice(existing.value.end);
    }
    const last = node.properties.at(-1);
    if (!last) {
        return before.slice(0, node.start) + `{ "options": ${render(lineIndent(before, node.start))} }` + before.slice(node.end);
    }
    const indent = lineIndent(before, last.keyStart);
    const separator = before.slice(node.start, last.keyStart).includes("\n") ? ",\n" + indent : ", ";
    return before.slice(0, last.value.end) + separator + `"options": ${render(indent)}` + before.slice(last.value.end);
}
export function saveConfigOrder(provider, order) {
    const operation = pending.then(async () => {
        const { path, before, index, entry } = await document(true);
        const options = entry.options ??= {};
        (options.accountOrder ??= {})[provider] = order;
        if (order.length >= 2 && !options.enabledProviders?.includes(provider))
            options.enabledProviders = [...(options.enabledProviders ?? []), provider];
        const after = updateOptions(before, index, options);
        if (!isDeepStrictEqual(parseJsonc(after).plugins[index].options, options))
            throw Error("Could not update opencode.json safely");
        const tmp = path + "." + randomUUID() + ".tmp";
        try {
            await writeFile(tmp, after, { flag: "wx", flush: true, mode: (await stat(path)).mode & 0o777 });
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
