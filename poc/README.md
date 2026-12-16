# toolchain-overview

Overview of the toolchain packages behind projects created from one or more templates,
on GitHub or on another git host. What the templates bring is merged into one overview.
The result is in [OVERVIEW.md](./OVERVIEW.md).

## How it works

Only each template is read from its repository; everything else comes from the npm registry.
For each template:

1. **Lockfile**: every tracked package in `package-lock.json` (see below).
2. **CI files**: package names in one of the `scopes` that the template's CI files mention, such as a release preset.
   Their dependencies are not followed.
3. **`addPackages`**: packages added by hand to a template in `config.json`, for what the steps above cannot find.
4. **Bundled packages**: the published build (tarball) of every package found is read in memory,
   and its JavaScript and source maps are searched for paths a bundler leaves behind:
   `node_modules/<name>/dist/` (or `src/`, `lib/`), and `../<folder>/dist/` from a package in the same monorepo,
   read as `<scope><folder>`. A name found there counts when it is tracked and in the registry.
   Bundled packages are searched the same way in turn.
   They are no dependencies, so they are not in the registry's package data: the build is the only place they show.

A package is tracked when its name starts with one of the `scopes`, is in a template's `addPackages`,
or is published from a repo of a GitHub owner in `hosts` (which finds unscoped names).
Templates themselves and `ignorePackages` never count.

The requests:

| What | Where | Requests |
|---|---|---|
| Unscoped package names | GitHub owners only | the owner's repos, and `package.json` in the root of each |
| The template | its host | `package.json`, the lockfile, the file list and each CI file |
| Package data | npm registry | the packument of packages from CI files, `addPackages` and bundled candidates |
| Published builds | npm registry | the tarball of every package found |

Every URL is requested at most once per run. `--render-only` makes no requests.

## Update

Requires Node.js 22 or later. There is nothing to install.

```bash
node generate.mjs
```

If a host uses a certificate from a private CA, point `NODE_EXTRA_CA_CERTS` to it.

### Tokens

Each host reads its token from `TOOLCHAIN_OVERVIEW_` followed by its id in `config.json` in capitals and `_TOKEN`:
`github` reads `TOOLCHAIN_OVERVIEW_GITHUB_TOKEN`, `other` reads `TOOLCHAIN_OVERVIEW_OTHER_TOKEN`.
The prefix means a token set for something else, such as `GITHUB_TOKEN`, is never picked up. Set `token` on a host to name another variable.
The simplest is a file `.env` next to `generate.mjs`, which git ignores:

```bash
TOOLCHAIN_OVERVIEW_GITHUB_TOKEN=github_pat_…
TOOLCHAIN_OVERVIEW_OTHER_TOKEN=…
TOOLCHAIN_OVERVIEW_NPM_TOKEN_NPM_EXAMPLE_SE=…
```

Variables already set in the environment win over `.env`. The script only reads, so give each token as little as possible:

- **GitHub**: a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new)
  with repository access "Public repositories" and no permissions, and an expiry.
  The script only reads public repos; the token only raises the API limit from 60 to 5000 requests an hour.
  Such a token can do nothing else if it leaks.
- **Other hosts**: an access token that can only read repositories, for the template repos.
- **npm registries**: each template's packages are looked up in the registry set as `registry` on the template in `config.json`,
  and builds are only downloaded from that registry's host. There is no fallback, and the lockfile's `resolved` URLs are not used.
  `registry` is required for every template and has no default, so a forgotten setting never sends package names to public npm.
  A private registry reads its token from `TOOLCHAIN_OVERVIEW_NPM_TOKEN_` followed by its host name in capitals,
  e.g. `TOOLCHAIN_OVERVIEW_NPM_TOKEN_NPM_EXAMPLE_SE` for `https://npm.example.se/repository/npm`; the error message names it when one is missing.
  It is sent as `Bearer`; write the value as `Basic …` to send that instead. Use a read-only account where the registry allows it.
  `~/.npmrc` is never read, so your own npm login is not used.

Tokens are only sent over https and never to registry.npmjs.org, where everything the script reads is public.
Published builds larger than 50 MB (200 MB unpacked) stop the run.

### Run parts

Each template's result is saved in `results/templates/`, and the package names found on each GitHub host in `results/hosts/`.
The report is always built from all saved results, so parts can be run one at a time:

```bash
node generate.mjs --only other                     # templates on one host
node generate.mjs --only app-template,other        # templates by label
node generate.mjs --render-only                    # no requests: rebuild the report from saved results
```

`--render-only` is enough after changing texts, areas or `ignorePackages` in `config.json`.
Changing `scopes` or a template needs a run of the templates concerned.
A template without a saved result is left out and listed under "Kunde inte kontrolleras".
Keep `results/` in the repository, or a later partial run cannot reuse it.

## Maintain

`generate.mjs` runs the steps; the parts are in `lib/`:
`http.mjs` (requests, tokens, error messages), `hosts.mjs` (GitHub and the other host types),
`registry.mjs` (npm registries), `analyse.mjs` (what one template brings),
`results.mjs` (saved results and merging) and `report.mjs` (OVERVIEW.md and OVERVIEW.json).

[`config.schema.json`](./config.schema.json) describes `config.json`, so editors such as VS Code
complete keys, explain them on hover and mark mistakes. Keep it in step when adding a setting.

`config.json` holds the parts written by hand:

- `hosts`: where repositories live. `type` is `github`, or for another host one of the types in `config.schema.json`,
  which also needs `url`.
  On GitHub, `owners` lists further organisations whose published packages are tracked; a template's owner is always included.
  Their repos are listed to find package names outside the `scopes`.
  The repos of another host are not listed:
  there, tracked package names come from `scopes` and `addPackages` only, and `owners` is not allowed.
  `aliases` lists more host names, such as an SSH host that differs from the web host.
- `templates`: where the search starts, each with the `url` of its repository and its `registry`,
  e.g. `{ "url": "https://github.com/example-org/app-template", "registry": "https://registry.npmjs.org" }`.
  The URL must be on one of the `hosts`, which gives its type and token. Browser and clone URLs both work.
  Besides the lockfile, the template's CI files are read (workflow files and other usual CI files),
  and every package name in one of the `scopes` found there counts, such as a release preset. Their dependencies are not followed.
  Add `label` for another name, or `path` or `lockfile` when the template is not at the root of its repo.
  `registry` is the npm registry the template's packages are looked up in, as an https URL including any path (see Tokens).
  `addPackages` adds packages to that template that the search cannot find, e.g. a release preset's dependencies, an unscoped package
  or an unscoped package bundled from a sibling folder: `"addPackages": ["@example/release-common"]`.
  They must be in the template's registry, and their builds are searched for bundled packages like any other.
  A name in `addPackages` that is found anyway is logged, so the list can be kept short.
- `ignorePackages`: for all templates, packages to ignore completely, even when found or in `addPackages`:
  not counted, not searched and not reported as stale.
  `"@other-scope"` (or `"@other-scope/"`) ignores a whole scope, anything else is one exact package name,
  e.g. `"ignorePackages": ["@other-scope", "@example/some-package"]`.
- `packages`: the area of each package and what it helps with.
  Set `box` to a name in `boxes` to group packages in the diagram, or to `false` to leave one out of it.
- `scopes`: name prefixes of the packages to track. Names in the first scope are shown without it in the diagram.
- `title`: the heading of the report.
- `extras`: boxes shown in the diagram that are never counted.

## Output

- `OVERVIEW.md`: the report, in Swedish.
- `OVERVIEW.json`: the same result for tools and for comparing runs with `git diff`.
  For each package: its area, how it was found (`lockfile`, `release setup`, `manual` or `bundled`, with `bundledIn`)
  and the version each template gets. Also the templates, `unclassified`, `stale`, `ignored` and `unresolved`.
  Keys and lists are sorted, so a diff only shows real changes.

A file is only rewritten when something other than the date has changed.

After a run, check the sections "Oklassificerade" and "Finns i config.json men hittas inte längre" in OVERVIEW.md.
A package that is no longer found, but still belongs, can be added to the template's `addPackages`.

### Example with GitHub and another host

```json
"hosts": {
    "github": { "type": "github", "owners": ["example-org"] },
    "other": { "type": "…", "url": "https://git.example.se" }
},
"templates": [
    {
        "url": "https://github.com/example-org/app-template",
        "registry": "https://registry.npmjs.org"
    },
    {
        "url": "https://git.example.se/frontend/app-template",
        "path": "packages/template/",
        "registry": "https://npm.example.se/repository/npm"
    }
]
```

The hosts read `TOOLCHAIN_OVERVIEW_GITHUB_TOKEN` and `TOOLCHAIN_OVERVIEW_OTHER_TOKEN`.
Each host type sends its token with the scheme it expects; set `scheme` on a host to send another, such as `Basic`.
