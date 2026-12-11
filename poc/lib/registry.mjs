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

/** A few of names, for error messages */
const some = (names) => names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");

/* Published builds are read in memory, so their size is capped */
const maxTarball = 50 * 2 ** 20;
const maxUnpacked = 200 * 2 ** 20;

/**
 * Package lookups for one template. Every installed package in its lockfile must have a "resolved" URL,
 * all on one registry, and every package is looked up there; builds are downloaded only from that registry's host.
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

    /** label names the template in the error when its lockfile does not say where packages come from */
    function forLockfile(lock, label) {
        /* Every installed package must say where it came from. The root, workspace folders, links and
           dependencies bundled inside another package never have "resolved", so they are skipped */
        const unresolved = Object.entries(lock.packages ?? {})
            .filter(([key, entry]) => key.includes("node_modules/") && !entry.link && !entry.inBundle && !entry.resolved)
            .map(([key]) => key.split("node_modules/").pop());
        if (unresolved.length > 0) {
            throw new Problem(
                `${label}: ${unresolved.length} packages in the lockfile have no "resolved" URL (${some(unresolved)}), ` +
                    "so the registry they come from is unknown. Nothing was looked up. " +
                    "Generate the lockfile with a recent npm, which writes them.",
            );
        }

        /* ...and all from one registry, which every lookup then goes to: no guessing, no second registry */
        const byRegistry = new Map(); // registry -> package names installed from it
        for (const entry of Object.values(lock.packages ?? {})) {
            const found = parseResolved(entry.resolved);
            if (!found) continue; // git or file dependencies, not from a registry
            byRegistry.set(found.registry, [...(byRegistry.get(found.registry) ?? []), found.name]);
        }
        if (byRegistry.size === 0) throw new Problem(`${label}: no package in the lockfile comes from an npm registry. Nothing was looked up.`);
        if (byRegistry.size > 1) {
            const list = [...byRegistry].map(([registry, names]) => `${registry} (${names.length}: ${some(names)})`).join("; ");
            throw new Problem(`${label}: the lockfile installs from more than one registry: ${list}. Nothing was looked up.`);
        }
        const [main] = byRegistry.keys();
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
