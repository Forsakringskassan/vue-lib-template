/**
 * What one template brings: its lockfile, its CI setup, packages listed by hand,
 * and packages bundled into their published builds. Only the template itself is read from its repo.
 */
import { Problem } from "./http.mjs";
import { log } from "./progress.mjs";

/** Reads the template's package.json and lockfile */
export async function readTemplate(template) {
    const { host, owner, repo } = template;
    const manifest = JSON.parse(await host.file(owner, repo, `${template.path ?? ""}package.json`));
    const lock = JSON.parse(await host.file(owner, repo, template.lockfile ?? `${template.path ?? ""}package-lock.json`));
    return { name: manifest.name, version: lock.version ?? manifest.version ?? null, lock };
}

/** Published builds downloaded at once */
const parallelBuilds = 6;

const escape = (text) => text.replaceAll(/[$()*+.?[\\\]^{|}]/g, "\\$&");

/** CI files in their usual places, read for package names the lockfile does not have */
const ciFiles =
    /^(\.github|\.gitea|\.forgejo)\/workflows\/[^/]+\.ya?ml$|^Jenkinsfile$|^\.gitlab-ci\.yml$|^bitbucket-pipelines\.yml$/;

/** Packages in the scopes that only the CI configuration refers to, such as the release preset */
async function ciPackages(template, scopes) {
    const { host, owner, repo } = template;
    const { paths } = await host.files(owner, repo);
    const name = new RegExp(`(?:${scopes.map(escape).join("|")})[a-z0-9._~-]*[a-z0-9_~-]`, "g");
    const found = new Set();
    for (const path of paths.filter((path) => ciFiles.test(path))) {
        const text = (await host.file(owner, repo, path)).toString();
        for (const [match] of text.matchAll(name)) found.add(match);
    }
    return [...found];
}

/**
 * Everything one template brings. Requests are cached, so packages shared by templates are read once.
 * isTracked decides which packages count, isIgnored which are left out even when listed in "addPackages".
 */
export async function analyse(template, { scopes, isTracked, isIgnored, packument, builtCode }) {
    const shipped = new Map(); // name -> { via, version, bundledIn }

    /* 1. Everything in the template lockfile */
    for (const [key, entry] of Object.entries(template.lock.packages ?? {})) {
        if (!key.includes("node_modules/") || entry.link) continue;
        const name = key.split("node_modules/").pop();
        if (isTracked(name) && !shipped.has(name)) shipped.set(name, { via: "lockfile", version: entry.version });
    }

    /* 2. Packages that only the template's CI configuration refers to, such as a release preset. Their dependencies are not followed */
    async function add(name, via) {
        const data = await packument(name);
        if (!data) throw new Problem(`${template.label}: ${name} is not in the registry its packages are looked up in`);
        shipped.set(name, { via, version: data["dist-tags"].latest });
    }
    log(`${template.label}: ${shipped.size} packages in the lockfile, reading the CI setup`);
    for (const name of await ciPackages(template, scopes)) {
        if (isTracked(name) && !shipped.has(name)) await add(name, "release setup");
    }

    /* 3. Packages added by hand in config.json ("addPackages"), for what cannot be found */
    for (const name of template.addPackages ?? []) {
        if (shipped.has(name)) log(`${template.label}: ${name} is in "addPackages" but was found anyway (${shipped.get(name).via})`);
        else if (!isIgnored(name)) await add(name, "manual");
    }
    log(`${template.label}: ${shipped.size} packages with the CI setup and "addPackages"`);

    /*
     * 4. Packages whose code is bundled into another package's published build. A bundled package is no dependency,
     * so it is found by the paths a bundler leaves behind: node_modules/<name>/dist/, or ../<folder>/dist/
     * for a package in the same monorepo, taken as <scope><folder>
     */
    async function bundledIn(host, code) {
        const names = new Set();
        for (const [, name] of code.matchAll(/node_modules\/((?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+)\/(?:dist|src|lib)\//g)) {
            names.add(name);
        }
        for (const [, folder] of code.matchAll(/\.\.\/([a-z0-9._~-]+)\/(?:dist|src)\//g)) {
            for (const scope of scopes) names.add(`${scope}${folder}`);
        }
        const found = [];
        for (const name of names) {
            if (name !== host && isTracked(name) && (await packument(name))) found.push(name);
        }
        return found;
    }
    /* Several builds are downloaded at once. A bundled package found on the way joins the queue */
    const inspect = [...shipped.keys()];
    let inspected = 0;
    async function worker() {
        while (inspect.length > 0) {
            const host = inspect.shift();
            const found = await bundledIn(host, await builtCode(host, shipped.get(host).version));
            inspected++;
            if (inspected === 1 || inspected % 10 === 0 || inspect.length === 0) {
                log(`${template.label}: reading published builds, ${inspected}/${inspected + inspect.length}`);
            }
            for (const name of found) {
                const existing = shipped.get(name);
                if (!existing) {
                    /* Set before awaiting, so two builds that bundle the same package add it once */
                    const entry = { via: "bundled", version: undefined, bundledIn: [host] };
                    shipped.set(name, entry);
                    entry.version = (await packument(name))["dist-tags"].latest;
                    inspect.push(name);
                } else if (existing.via === "bundled" && !existing.bundledIn.includes(host)) {
                    existing.bundledIn.push(host);
                }
            }
        }
    }
    /* Workers stop when the queue is empty; packages added while others still ran start a new round */
    while (inspect.length > 0) {
        await Promise.all(Array.from({ length: Math.min(parallelBuilds, inspect.length) }, worker));
    }

    const packages = [...shipped].sort(([a], [b]) => a.localeCompare(b));
    for (const [, entry] of packages) entry.bundledIn?.sort();
    return {
        label: template.label,
        name: template.name,
        version: template.version,
        packages: Object.fromEntries(packages),
    };
}
