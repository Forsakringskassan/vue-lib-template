/**
 * npm registries: package data and published builds.
 * Each template's registry comes from "registry" in config.json, never from its lockfile. Tokens come only from the environment
 * or .env, one variable per registry host; .npmrc is never read, so a personal npm login is never used.
 */
import { gunzipSync } from "node:zlib";
import { variablePrefix } from "./hosts.mjs";
import { Problem, addCredential, addHeader, json, request, trim } from "./http.mjs";

const npmjs = "https://registry.npmjs.org";

/** The environment variable for a registry's token: https://npm.example.se/... -> TOOLCHAIN_OVERVIEW_NPM_TOKEN_NPM_EXAMPLE_SE */
export const registryTokenVariable = (registry) =>
    `${variablePrefix}NPM_TOKEN_${new URL(registry).hostname.toUpperCase().replaceAll(/[^A-Z0-9]/g, "_")}`;

/**
 * The registry to look a template's packages up in: "registry" in config.json.
 * Required for every template, without a default, so where package names are sent is always a written choice.
 */
export function registryOf(template) {
    const where = `Template ${template.url}`;
    if (template.registry === undefined) {
        throw new Problem(
            `${where}: set "registry" to the npm registry its packages are looked up in, ` +
                'e.g. { "url": "…", "registry": "https://npm.example.se/repository/npm" }.',
        );
    }
    const url = URL.canParse(template.registry) ? new URL(template.registry) : undefined;
    if (url?.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
        // the value is not repeated, as it may contain a password
        throw new Problem(`${where}: "registry" must be an https URL without credentials, query or #.`);
    }
    return trim(url.href);
}

/* Published builds are read in memory, so their size is capped */
const maxTarball = 50 * 2 ** 20;
const maxUnpacked = 200 * 2 ** 20;

/**
 * Package lookups in the templates' registries. Every package of a template is looked up in its registry,
 * and builds are downloaded only from that registry's host.
 * There is no fallback, so a template on a private registry never makes public npm see its package names.
 */
export function createRegistry() {
    const added = new Set();
    function addRegistry(registry) {
        if (added.has(registry)) return;
        added.add(registry);
        const label = `registry ${registry}`;
        /* Everything read on public npm is public, so no token is ever sent there */
        if (registry === npmjs) return addHeader(`${registry}/`, undefined, label, "No token is sent to public npm.");
        addCredential([`${registry}/`], { token: registryTokenVariable(registry) }, "Bearer", label);
    }

    const parsed = new Map(); // url -> parsed packument, as packuments are large
    function fetchPackument(registry, name) {
        const url = `${registry}/${name.replace("/", "%2F")}`;
        if (!parsed.has(url)) parsed.set(url, json(url, { optional: true }));
        return parsed.get(url);
    }

    /** Lookups in one registry, as returned by registryOf */
    function lookups(main) {
        addRegistry(main);

        /** All published data about a package, or null when the registry does not have it */
        const packument = (name) => fetchPackument(main, name);

        /** The JavaScript and source maps of a published build, read in memory: nothing is written to disk or executed */
        async function builtCode(name, version) {
            const data = await packument(name);
            const { tarball } = (data.versions[version] ?? data.versions[data["dist-tags"].latest]).dist;
            /* Builds are only downloaded from the registry itself, never from where it might point */
            if (new URL(tarball).origin !== new URL(main).origin) {
                throw new Problem(`${name}: ${main} points its build to ${tarball}, on another host. Nothing was downloaded.`);
            }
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

    return { lookups };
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
