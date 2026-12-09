/**
 * Where repositories live. Each host lists an owner's repos, a repo's files,
 * and reads a file from the default branch.
 */
import { Problem, addCredential, encodePath, json, request, trim } from "./http.mjs";
import { log } from "./progress.mjs";

const enc = encodeURIComponent;

/** Files read at once when listing what the GitHub owners publish */
const parallelReads = 16;

function github(spec, id) {
    const api = "https://api.github.com";
    addCredential([`${api}/`, "https://raw.githubusercontent.com/"], spec, "Bearer", id);
    return {
        async repos(owner) {
            /* The organisation's repo count gives the number of pages, so all pages are fetched at once */
            const { public_repos: count } = await json(`${api}/orgs/${enc(owner)}`);
            const pages = Array.from({ length: Math.max(1, Math.ceil(count / 100)) }, (_, i) => i + 1);
            const batches = await Promise.all(
                pages.map((page) => json(`${api}/orgs/${enc(owner)}/repos?type=public&per_page=100&page=${page}`)),
            );
            return batches.flat().map((repo) => repo.name);
        },
        async files(owner, repo) {
            const { tree, truncated } = await json(`${api}/repos/${enc(owner)}/${enc(repo)}/git/trees/HEAD?recursive=1`);
            return { paths: tree.filter((item) => item.type === "blob").map((item) => item.path), truncated };
        },
        file: (owner, repo, path, options) =>
            request(`https://raw.githubusercontent.com/${enc(owner)}/${enc(repo)}/HEAD/${encodePath(path)}`, options),
    };
}

/** Bitbucket Server / Data Center, REST API 1.0 */
function bitbucketServer(spec, id) {
    const base = trim(spec.url);
    const api = `${base}/rest/api/latest`;
    addCredential([`${base}/`], spec, "Bearer", id);
    async function paged(url) {
        const values = [];
        for (let start = 0; ; ) {
            const page = await json(`${url}?limit=1000&start=${start}`);
            values.push(...page.values);
            if (page.isLastPage) return values;
            start = page.nextPageStart;
        }
    }
    const repoUrl = (owner, repo) => `${api}/projects/${enc(owner)}/repos/${enc(repo)}`;
    return {
        repos: async (owner) => (await paged(`${api}/projects/${enc(owner)}/repos`)).map((repo) => repo.slug),
        files: async (owner, repo) => ({ paths: await paged(`${repoUrl(owner, repo)}/files`), truncated: false }),
        file: (owner, repo, path, options) => request(`${repoUrl(owner, repo)}/raw/${encodePath(path)}`, options),
    };
}

function gitea(spec, id) {
    const base = trim(spec.url);
    const api = `${base}/api/v1`;
    addCredential([`${base}/`], spec, "token", id);
    const repoUrl = (owner, repo) => `${api}/repos/${enc(owner)}/${enc(repo)}`;
    return {
        async repos(owner) {
            const kind = (await json(`${api}/orgs/${enc(owner)}`, { optional: true })) ? "orgs" : "users";
            const names = [];
            for (let page = 1; ; page++) {
                const batch = await json(`${api}/${kind}/${enc(owner)}/repos?limit=50&page=${page}`);
                if (batch.length === 0) return names;
                names.push(...batch.map((repo) => repo.name));
            }
        },
        async files(owner, repo) {
            const { default_branch: branch } = await json(repoUrl(owner, repo));
            const paths = [];
            for (let page = 1, seen = 0; ; page++) {
                const result = await json(
                    `${repoUrl(owner, repo)}/git/trees/${enc(branch)}?recursive=true&per_page=1000&page=${page}`,
                );
                const items = result.tree ?? [];
                seen += items.length;
                paths.push(...items.filter((item) => item.type === "blob").map((item) => item.path));
                if (!result.truncated || items.length === 0 || seen >= result.total_count) break;
            }
            return { paths, truncated: false };
        },
        file: (owner, repo, path, options) => request(`${repoUrl(owner, repo)}/raw/${encodePath(path)}`, options),
    };
}

const hostTypes = { github, "bitbucket-server": bitbucketServer, gitea };

/** Token variables carry this prefix, so a token set for something else, such as GITHUB_TOKEN, is never used */
export const variablePrefix = "TOOLCHAIN_OVERVIEW_";

/** The default environment variable for a host's token: github -> TOOLCHAIN_OVERVIEW_GITHUB_TOKEN */
export const tokenVariable = (id) => `${variablePrefix}${id.toUpperCase().replaceAll(/[^A-Z0-9]/g, "_")}_TOKEN`;

/** The hosts in the config, by id */
export function createHosts(config) {
    const hosts = new Map();
    for (const [id, written] of Object.entries(config.hosts)) {
        if (!hostTypes[written.type]) throw new Problem(`Unknown host type "${written.type}" for ${id}`);
        /* The token is read from TOOLCHAIN_OVERVIEW_<ID>_TOKEN unless "token" names another variable */
        const spec = { ...written, token: written.token ?? tokenVariable(id) };
        if (spec.owners && spec.type !== "github") {
            throw new Problem(`${id}: "owners" is only for github. The repos of other hosts are not listed.`);
        }
        const url = new URL(spec.url ?? "https://github.com");
        hosts.set(id, {
            id,
            type: spec.type,
            ...hostTypes[spec.type](spec, id),
            hostnames: [url.hostname, ...(spec.aliases ?? [])].map((name) => name.toLowerCase()),
            basePath: trim(url.pathname).toLowerCase(),
            owners: new Map((spec.owners ?? []).map((owner) => [owner.toLowerCase(), owner])), // lower case -> as written
        });
    }
    return hosts;
}

/** The configured host, owner and repo a repository URL points to, whatever the owner */
export function parseUrl(hosts, url) {
    url = url?.replace(/^git\+/, "");
    if (!url) return undefined;
    const shorthand = /^(?:github:)?([\w.-]+)\/([\w.-]+)$/.exec(url);
    if (shorthand) url = `https://github.com/${shorthand[1]}/${shorthand[2]}`;
    const match = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/](.*)$/i.exec(url);
    if (!match) return undefined;
    const hostname = match[1].toLowerCase();
    for (const host of hosts.values()) {
        if (!host.hostnames.includes(hostname)) continue;
        let path = `/${match[2].replace(/[#?].*$/, "")}`;
        if (host.basePath && path.toLowerCase().startsWith(`${host.basePath}/`)) path = path.slice(host.basePath.length);
        const segments = path.split("/").filter(Boolean);
        if (segments[0] === "scm") segments.shift(); // Bitbucket Server clone URL
        if (segments[0] === "projects" && segments[2] === "repos") segments.splice(0, 4, segments[1], segments[3]);
        const [owner, repo] = segments;
        if (owner && repo) return { host, owner, repo: repo.replace(/\.git$/, "") };
    }
    return undefined;
}

/** Names published from a GitHub host's owners' repos, including unscoped ones */
export async function ownedNames(host) {
    /* The owners are listed at once, then package.json is read in several repos at a time */
    const lists = await Promise.all(
        [...host.owners.values()].map(async (owner) => {
            log(`${host.id}: listing the repos of ${owner}`);
            return (await host.repos(owner)).map((repo) => ({ owner, repo }));
        }),
    );
    const queue = lists.flat();
    const total = queue.length;
    log(`${host.id}: reading package.json in ${total} repos`);
    const names = new Set();
    let read = 0;
    async function worker() {
        while (queue.length > 0) {
            const { owner, repo } = queue.shift();
            const body = await host.file(owner, repo, "package.json", { optional: true });
            if (++read % 50 === 0) log(`${host.id}: ${read}/${total} repos read`);
            let manifest;
            try {
                manifest = body && JSON.parse(body);
            } catch {
                continue; // a broken package.json in some repo should not stop the run
            }
            if (manifest?.name && !manifest.private) names.add(manifest.name);
        }
    }
    await Promise.all(Array.from({ length: parallelReads }, worker));
    return [...names].sort();
}
