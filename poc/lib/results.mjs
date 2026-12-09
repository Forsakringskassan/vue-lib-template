/**
 * Saved results, one file per template and per host, so parts can be run separately,
 * and the merge of all templates' results into one.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { log } from "./progress.mjs";

export const toJson = (value) => `${JSON.stringify(value, null, 4)}\n`;

/** Reads and writes results/<kind>/<name>.json below root */
export function createStore(root) {
    const resultsDir = new URL("results/", root);
    const file = (kind, name) => new URL(`${kind}/${encodeURIComponent(name)}.json`, resultsDir);
    return {
        read: (kind, name) => (existsSync(file(kind, name)) ? JSON.parse(readFileSync(file(kind, name), "utf8")) : undefined),
        write: (kind, name, value) => writeIfChanged(root, file(kind, name), toJson(value)),
    };
}

/** Writes only when something besides the date changed, so an unchanged run leaves no diff */
export function writeIfChanged(root, file, text, withoutDate = (it) => it) {
    const name = decodeURIComponent(file.pathname.slice(new URL(".", root).pathname.length));
    mkdirSync(new URL(".", file), { recursive: true });
    if (existsSync(file) && withoutDate(readFileSync(file, "utf8")) === withoutDate(text)) {
        log(`${name}: no changes`);
    } else {
        writeFileSync(file, text);
        log(`${name} written`);
    }
}

/**
 * Merges the templates' results. A package keeps the first way it was found,
 * in the order lockfile, release setup, manual, bundled, and records the version each template gets.
 */
export function mergeResults(included, results, isIgnored, missing) {
    const priority = ["lockfile", "release setup", "manual", "bundled"];
    const shipped = new Map(); // name -> { via, version, hosts, templates, versions }
    const unresolved = new Set(missing);
    for (const template of included) {
        const result = results.get(template.label);
        for (const [name, entry] of Object.entries(result.packages)) {
            if (isIgnored(name)) continue;
            if (!shipped.has(name)) {
                shipped.set(name, { via: entry.via, version: entry.version, hosts: [], templates: new Set(), versions: {} });
            }
            const merged = shipped.get(name);
            if (priority.indexOf(entry.via) < priority.indexOf(merged.via)) {
                Object.assign(merged, { via: entry.via, version: entry.version });
            }
            for (const host of entry.bundledIn ?? []) if (!merged.hosts.includes(host)) merged.hosts.push(host);
            merged.templates.add(template.label);
            merged.versions[template.label] = entry.version;
        }
    }
    for (const entry of shipped.values()) if (entry.via !== "bundled") entry.hosts = [];
    return { shipped, unresolved: [...unresolved].sort() };
}
