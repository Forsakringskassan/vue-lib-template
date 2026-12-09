/**
 * Requests with tokens, a cache, and errors that say what to do.
 */

/** An error the person running the script can act on: printed without a stack trace */
export class Problem extends Error {}

const cache = new Map();
export const stats = { requests: 0 };
const credentials = []; // { prefix, label, variable, header }: used for every URL that starts with prefix

export const trim = (url) => url.replace(/\/+$/, "");
export const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

/** Sends the token in spec.token's environment variable to every URL that starts with one of prefixes */
export function addCredential(prefixes, spec, scheme, label) {
    const token = spec.token && process.env[spec.token];
    for (const prefix of prefixes) {
        /* A value that starts with its scheme, such as "Basic dXNlcjpwYXNz", is sent as written */
        const header = token && (/^(Basic|Bearer|token) \S/.test(token) ? token : `${spec.scheme ?? scheme} ${token}`);
        credentials.push({ prefix, label, variable: spec.token, header });
    }
}

/** Sends a ready Authorization header to every URL that starts with prefix. help says how to get access when refused */
export function addHeader(prefix, header, label, help) {
    credentials.push({ prefix, label, header, help });
}

const tokenHelp = ", in the environment or in .env (see Tokens in README.md)";

function networkProblem(url, error) {
    const code = error.cause?.code ?? error.cause?.message ?? error.message;
    const { host } = new URL(url);
    if (/ENOTFOUND|EAI_AGAIN/.test(code)) {
        return `Cannot find ${host} (${code}). Check its url in config.json, and that you are on a network or VPN that reaches it.`;
    }
    if (/ECONNREFUSED|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|CONNECT_TIMEOUT/.test(code)) {
        return `Cannot connect to ${host} (${code}). Check that you are on a network or VPN that reaches it, and any proxy.`;
    }
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ISSUER/.test(code)) {
        return `${host} uses a certificate Node.js does not trust (${code}). Set NODE_EXTRA_CA_CERTS to the organisation's CA certificate (a PEM file).`;
    }
    return `Request to ${url} failed: ${code}`;
}

function httpProblem(url, response, credential) {
    const where = credential?.label ?? new URL(url).host;
    const status = `${response.status} ${response.statusText}`.trim();
    const unset = credential?.variable && !credential.header;
    if ([403, 429].includes(response.status) && response.headers.get("x-ratelimit-remaining") === "0") {
        const reset = Number(response.headers.get("x-ratelimit-reset"));
        const until = reset ? ` until ${new Date(reset * 1000).toTimeString().slice(0, 5)}` : "";
        return `${where}: the API rate limit is used up${until}.${unset ? ` Set ${credential.variable} to get a higher limit${tokenHelp}.` : ""}`;
    }
    if (response.status === 429) {
        const after = response.headers.get("retry-after");
        return `${where}: too many requests (${status})${after ? `, try again in ${after} seconds` : ""}.`;
    }
    if ([401, 403].includes(response.status)) {
        if (credential?.help) return `${where} refused ${url} (${status}). ${credential.help}`;
        if (!credential?.variable) {
            return `${where} refused ${url} (${status}). No token is sent to this address.`;
        }
        if (unset) return `${where} refused ${url} (${status}). Set ${credential.variable}${tokenHelp}.`;
        if (response.status === 401) {
            return `${where} did not accept ${credential.variable} (${status}). It may be expired or mistyped, or the host may need another "scheme".`;
        }
        return `${where}: ${credential.variable} has no access to ${url} (${status}). Check the token's permissions.`;
    }
    return `${where}: ${status} for ${url}`;
}

/** Reads a response body, stopping when it grows past maxBytes */
async function readLimited(url, response, maxBytes) {
    const tooLarge = () => new Problem(`${url} is larger than ${Math.round(maxBytes / 2 ** 20)} MB, which is not expected here.`);
    if (Number(response.headers.get("content-length")) > maxBytes) {
        await response.body?.cancel();
        throw tooLarge();
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
        size += chunk.length;
        if (size > maxBytes) throw tooLarge();
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

/** Fetches url once per run. A 404 gives null when optional, otherwise every failure throws a Problem */
export async function request(url, { optional = false, maxBytes } = {}) {
    const credential = credentials.find(({ prefix }) => url.startsWith(prefix));
    if (!cache.has(url)) {
        const headers = { "User-Agent": "toolchain-overview" };
        if (credential?.header) headers.Authorization = credential.header;
        stats.requests++;
        cache.set(
            url,
            fetch(url, { headers }).then(
                async (response) => {
                    if (response.status === 404) return null;
                    if (!response.ok) throw new Problem(httpProblem(url, response, credential));
                    return maxBytes ? readLimited(url, response, maxBytes) : Buffer.from(await response.arrayBuffer());
                },
                (error) => {
                    throw new Problem(networkProblem(url, error));
                },
            ),
        );
    }
    const body = await cache.get(url);
    if (body === null && !optional) {
        // Gitea and Bitbucket answer 404 for a private repo the caller may not read
        const hint = credential?.variable && !credential.header ? ` If it is private, set ${credential.variable}${tokenHelp}.` : "";
        throw new Problem(`Not found: ${url}.${hint}`);
    }
    return body;
}

export async function json(url, options) {
    const body = await request(url, options);
    return body && JSON.parse(body);
}
