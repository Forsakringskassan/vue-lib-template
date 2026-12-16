/**
 * Generates OVERVIEW.md and OVERVIEW.json from published data and config.json.
 *
 * Starts from every template in config.json, on GitHub or another host,
 * and merges what they bring into one overview. Each template's result is saved in results/,
 * so templates can be run separately:
 *
 *   node generate.mjs                    all templates
 *   node generate.mjs --only <names>     templates by label or host id, comma separated
 *   node generate.mjs --render-only      no requests, only rebuild the report from results/
 *
 * Tokens are read from environment variables, or from .env next to this script: see README.md.
 * Any failed request aborts the run with an explanation, so a partial count is never written.
 */
import { readFileSync } from "node:fs";
import { analyse, readTemplate } from "./lib/analyse.mjs";
import { createHosts, ownedNames, parseUrl } from "./lib/hosts.mjs";
import { Problem, stats } from "./lib/http.mjs";
import { elapsed, log } from "./lib/progress.mjs";
import { createRegistry, registryOf } from "./lib/registry.mjs";
import { report } from "./lib/report.mjs";
import { createStore, mergeResults, writeIfChanged } from "./lib/results.mjs";

process.on("uncaughtException", (error) => {
    console.error(error instanceof Problem ? `Error: ${error.message}` : error);
    console.error("Nothing was written.");
    process.exitCode = 1;
});

const root = new URL(".", import.meta.url);

/* Tokens may be kept in .env next to this script (git-ignored). Variables already set win */
try {
    process.loadEnvFile(new URL(".env", root));
} catch (error) {
    if (error.code !== "ENOENT") throw error;
}
const config = JSON.parse(readFileSync(new URL("config.json", root), "utf8"));
const store = createStore(root);
const hosts = createHosts(config);
const registry = createRegistry();

/* A template is { url, registry, ... }. A plain URL string is read too, to get the error about its missing registry */
const templates = config.templates.map((entry) => {
    const spec = typeof entry === "string" ? { url: entry } : entry;
    const found = parseUrl(hosts, spec.url);
    if (!found) throw new Problem(`Template ${spec.url}: not a repository URL on a host in config.json`);
    const { host, owner, repo } = found;
    if (!host.owners.has(owner.toLowerCase())) host.owners.set(owner.toLowerCase(), owner);
    return { ...spec, host, owner, repo, label: spec.label ?? repo, registry: registryOf(spec) };
});

/* Which templates to run: all, or those named with --only (labels or host ids); none with --render-only */
const args = process.argv.slice(2);
const renderOnly = args.includes("--render-only");
const onlyIndex = args.indexOf("--only");
const only = onlyIndex >= 0 ? (args[onlyIndex + 1] ?? "").split(",").filter(Boolean) : undefined;
if (onlyIndex >= 0 && only.length === 0) throw new Problem("--only needs template labels or host ids, e.g. --only github");
const unknownArgs = args.filter(
    (arg, i) => !["--render-only", "--only"].includes(arg) && !(onlyIndex >= 0 && i === onlyIndex + 1),
);
if (unknownArgs.length > 0) throw new Problem(`Unknown argument: ${unknownArgs.join(" ")}. Use --only <names> or --render-only.`);
for (const name of only ?? []) {
    if (!templates.some((t) => t.label === name || t.host.id === name)) {
        throw new Problem(`--only ${name}: no template label or host id with that name in config.json`);
    }
}
const selected = renderOnly ? [] : templates.filter((t) => !only || only.includes(t.label) || only.includes(t.host.id));
log(
    selected.length > 0
        ? `Running ${selected.map((t) => t.label).join(", ")} (${selected.length} of ${templates.length} templates)`
        : "Rebuilding the report from saved results, without requests",
);

/** "@other-scope" or "@other-scope/" ignores a scope, anything else one package name */
const ignored = (config.ignorePackages ?? []).map((entry) =>
    entry.startsWith("@") && !entry.slice(0, -1).includes("/") ? `${entry.replace(/\/$/, "")}/` : entry,
);
const isIgnored = (name) => ignored.some((entry) => (entry.endsWith("/") ? name.startsWith(entry) : name === entry));

/*
 * Unscoped names to track come from the GitHub owners' repos. Other hosts are not listed:
 * names there come from scopes and "addPackages".
 * Hosts of the selected templates are listed again, the others' names are reused when saved.
 */
const freshHosts = new Set(selected.map((t) => t.host.id));
const ownNames = new Set();
const hostResults = new Map();
if (selected.length > 0) {
    for (const host of hosts.values()) {
        if (host.type !== "github" || host.owners.size === 0) continue;
        const saved = freshHosts.has(host.id) ? undefined : store.read("hosts", host.id);
        const names = saved ?? (await ownedNames(host));
        if (!saved) hostResults.set(host.id, names);
        for (const name of names) ownNames.add(name);
    }
}

const templateNames = new Set();
for (const template of templates) {
    if (selected.includes(template)) {
        Object.assign(template, await readTemplate(template));
        template.lookups = registry.lookups(template.registry);
    }
    else template.name = store.read("templates", template.label)?.name;
    if (template.name) templateNames.add(template.name);
}
const listedByHand = new Set(templates.flatMap((template) => template.addPackages ?? []));
const isTracked = (name) =>
    !templateNames.has(name) &&
    !isIgnored(name) &&
    (ownNames.has(name) || listedByHand.has(name) || config.scopes.some((scope) => name.startsWith(scope)));

/* Run the selected templates and save their results */
const results = new Map();
for (const template of selected) {
    log(`${template.label}: started (${selected.indexOf(template) + 1}/${selected.length})`);
    const { packument, builtCode, registry: from } = template.lookups;
    log(`${template.label}: packages are looked up in ${from}`);
    const result = await analyse(template, { scopes: config.scopes, isTracked, isIgnored, packument, builtCode });
    results.set(template.label, result);
    log(`${template.label}: done, ${Object.keys(result.packages).length} packages`);
}
for (const [id, names] of hostResults) store.write("hosts", id, names);
for (const result of results.values()) store.write("templates", result.label, result);

/* Reuse saved results for the other templates */
const missing = [];
for (const template of templates) {
    if (results.has(template.label)) continue;
    const saved = store.read("templates", template.label);
    if (saved) {
        results.set(template.label, saved);
        log(`${template.label}: saved result reused`);
    } else {
        missing.push(`${template.label}: inget sparat resultat än, kör \`node generate.mjs --only ${template.label}\``);
        log(`${template.label}: no saved result, left out`);
    }
}
const included = templates.filter((template) => results.has(template.label));
if (included.length === 0) throw new Problem("No template has a result. Run without --render-only first.");
for (const template of included) template.version = results.get(template.label).version;

/* Merge and write */
const merged = mergeResults(included, results, isIgnored, missing);
const { markdown, json, counts } = report({ config, included, ignored, isIgnored, ...merged });
writeIfChanged(root, new URL("OVERVIEW.md", root), markdown, (text) => text.replace(/^Genererad \d{4}-\d{2}-\d{2}/m, "Genererad"));
writeIfChanged(root, new URL("OVERVIEW.json", root), json, (text) => text.replace(/^ {4}"generated": "[^"]*",$/m, ""));
log(
    `Finished in ${elapsed()} with ${stats.requests} requests. ${included.length} template${included.length === 1 ? "" : "s"}, ${counts.names} shipped (${counts.bundled} bundled), ` +
        `${counts.unclassified} unclassified, ${counts.stale} stale`,
);
