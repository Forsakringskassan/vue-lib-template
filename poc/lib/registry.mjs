/**
 * npm registries: package data and published builds.
 * Registries come from the "resolved" URLs in each template's lockfile. Tokens come only from the environment
 * or .env, one variable per registry host; .npmrc is never read, so a personal npm login is never used.
 */
import { gunzipSync } from "node:zlib";
import { variablePrefix } from "./hosts.mjs";
import { Problem, addCredential, addHeader, json, request } from "./http.mjs";

const npmjs = "https://registry.npmjs.org";

/** The environment variable for a registry's token: https://nexus.example.se/... -> TOOLCHAIN_OVERVIEW_NPM_TOKEN_NEXUS_EXAMPLE_SE */
export const registryTokenVariable = (registry) =>
    `${variablePrefix}NPM_TOKEN_${new URL(registry).hostname.toUpperCase().replaceAll(/[^A-Z0-9]/g, "_")}`;

/** The registry and package name of a lockfile's "resolved" tarball URL, such as https://host/path/@scope/name/-/name-1.0.0.tgz */
export function parseResolved(resolved) {
    const match = /^(https?:\/\/.+?)\/((?:@[^/]+(?:\/|%2f))?[^/@][^/]*)\/-\/[^/]+$/i.exec(resolved ?? "");
    return match ? { registry: match[1], name: decodeURIComponent(match[2]) } : undefined;
}

/* Published builds are read in memory, so their size is capped */
const maxTarball = 50 * 2 ** 20;
const maxUnpacked = 200 * 2 ** 20;

/**
 * Package lookups for one template. A package in its lockfile is looked up in the registry it was installed from,
 * any other package in the registry most of the lockfile came from. There is no fallback to other registries,
 * so a template on a private registry is only looked up there and public npm is never asked about its packages.
 */
export function createRegistry() {
    const added = new Set();
    function addRegistry(registry) {
        if (added.has(registry)) return;
        added.add(registry);
        const label = `registry ${registry}`;
        /* Everything read on public npm is public, so no token is ever sent there */
        if (registry === npmjs) return addHeader(`${registry}/`, undefined, label, "No token is sent to public npm.");
        /* Tokens only travel encrypted: a registry on plain http gets none */
        if (!registry.startsWith("https://")) {
            return addHeader(`${registry}/`, undefined, label, `${registry} is not https, so no token is sent to it.`);
        }
        addCredential([`${registry}/`], { token: registryTokenVariable(registry) }, "Bearer", label);
    }

    const parsed = new Map(); // url -> parsed packument, as packuments are large
    function fetchPackument(registry, name) {
        const url = `${registry}/${name.replace("/", "%2F")}`;
        if (!parsed.has(url)) parsed.set(url, json(url, { optional: true }));
        return parsed.get(url);
    }

    function forLockfile(lock) {
        const registryOf = new Map(); // package name -> registry it was installed from
        const counts = new Map();
        for (const entry of Object.values(lock.packages ?? {})) {
            const found = parseResolved(entry.resolved);
            if (!found) continue;
            addRegistry(found.registry);
            counts.set(found.registry, (counts.get(found.registry) ?? 0) + 1);
            if (!registryOf.has(found.name)) registryOf.set(found.name, found.registry);
        }
        const main = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? npmjs;
        addRegistry(main);

        /** All published data about a package, or null when its registry does not have it */
        const packument = (name) => fetchPackument(registryOf.get(name) ?? main, name);

        /** The JavaScript and source maps of a published build, read in memory: nothing is written to disk or executed */
        async function builtCode(name, version) {
            const data = await packument(name);
            const { tarball } = (data.versions[version] ?? data.versions[data["dist-tags"].latest]).dist;
            let unpacked;
            try {
                unpacked = gunzipSync(await request(tarball, { maxBytes: maxTarball }), { maxOutputLength: maxUnpacked });
            } catch (error) {
                if (error instanceof RangeError || error.code === "ERR_BUFFER_TOO_LARGE") {
                    throw new Problem(`${tarball} unpacks to more than ${maxUnpacked / 2 ** 20} MB, which is not expected here.`);
                }
                throw error;
            }
            const files = [];
            for (const { name: path, content } of tarEntries(unpacked)) {
                if (/\.([cm]?js|map)$/.test(path)) files.push(content.toString());
            }
            return files.join("\n");
        }

        return { registry: main, packument, builtCode };
    }

    return { forLockfile };
}

function* tarEntries(buffer) {
    for (let offset = 0; offset + 512 <= buffer.length; ) {
        const field = (start, length) => buffer.toString("utf8", offset + start, offset + start + length).split("\0")[0];
        const name = field(0, 100);
        if (!name) return;
        const size = Number.parseInt(field(124, 12).trim() || "0", 8);
        yield { name, content: buffer.subarray(offset + 512, offset + 512 + size) };
        offset += 512 + Math.ceil(size / 512) * 512;
    }
}
