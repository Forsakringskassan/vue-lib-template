import { type BuildContext } from "cloneman";
import pkg from "../package.json" with { type: "json" };

/**
 * Read the current version from `package.json` on disk.
 *
 * The statically imported `pkg` is cached by the module loader and during a
 * release this hook runs twice in the same process (before and after
 * semantic-release bumps the version), so `pkg.version` would be stale. The
 * query string makes each import a new module, bypassing the cache.
 *
 * Can be replaced with the version from the build context once available:
 * https://github.com/Forsakringskassan/cloneman/issues/243
 */
async function getCurrentVersion(): Promise<string> {
    const url = `../package.json?t=${String(Date.now())}`;
    const mod = (await import(url, { with: { type: "json" } })) as {
        default: typeof pkg;
    };
    return mod.default.version;
}

export async function build({ buildTemplate }: BuildContext): Promise<void> {
    const template = await buildTemplate(pkg.name, {
        managedFiles: [
            ".agents/**",
            ".editorconfig",
            ".github/workflows/build.yml",
            ".htmlvalidate.json",
            ".vscode/**",
            "api-extractor.lib.json",
            "api-extractor.mocks.json",
            "api-extractor.selectors.json",
            "babel.config.js",
            "cypress/fixtures/example.json",
            "cypress/support/**",
            "cypress/tsconfig.json",
            "cypress/types/**",
            "cypress.config.ts",
            "docs/build.mts",
            "docs/package.json",
            "docs/src/**",
            "docs/templates/**",
            "docs/tsconfig.json",
            "eslint.config.mjs",
            "Jenkinsfile",
            "LICENSE.md",
            "README.md",
            "renovate.json",
            "tsconfig.cypress.json",
            "tsconfig.json",
            "tsconfig.lib.json",
            "tsconfig.selectors.json",
            "vite.config.mts",
        ],
        partiallyManagedFiles: [
            {
                filename: ".gitignore",
                include: {
                    above: "--- Add local changes below ---",
                },
            },
            {
                filename: ".htmlvalidateignore",
                include: {
                    above: "--- Add local changes below ---",
                },
            },
            {
                filename: ".prettierignore",
                include: {
                    above: "--- Add local changes below ---",
                },
            },
            {
                filename: "src/theme.scss",
                include: {
                    above: "--- Add local changes below ---",
                },
            },
        ],
        ignoredFiles: [
            /* files used only by template, not for user repository */
            ".agents/skills/code-review/**",
            ".github/actions/**", // referenced from the template repository
            ".github/workflows/issues.yml",
            ".github/workflows/release.yml",
            "AGENTS.md",

            ".npmrc", // does not work internally yet
            "package-lock.json", // consumers are expected to use custom dependencies
        ],
        ignoredDependencies: [
            "@fkui/*",
            "!@fkui/tsconfig",
            "@forsakringskassan/*-api",
            "fk-icons",
        ],
        removeFiles: [
            "api-extractor.json", // split into multiple files
            "index.html", // does not need to use custom template
            "jest.setup.ts", // template uses vitest
            "project.code-workspace", // replaced with .vscode folder
            "tsconfig-consumer.json", // replaced by @fkui/tsconfig
            "vite.config.ts", // replaced by vite.config.mts
            "src/vite-dev/app.vue", // npm start uses default entry from @forsakringskassan/vite-lib-config

            /* obsolete cypress configuration files */
            "cypress/support/commands/forced-colors.ts",
            "cypress/support/component-index.html",
            "cypress/types/cy-mount.d.ts",
            "cypress/types/forced-colors.d.ts",

            /* renamed files */
            "etc/vue-lib-template-selectors.api.md",
            "etc/vue-lib-template.api.md",
            "docs/src/bundle-mocks.mjs",

            /* replaced by FcCatInfo */
            "docs/components/AwesomeComponent.md",
            "src/examples/DummyExample.vue",
            "src/AwesomeComponent.cy.ts",
            "src/AwesomeComponent.vue",
            "src/AwesomeComponentLogic.spec.ts",
            "src/awesome-component-logic.ts",
        ],
        uninstallDependencies: [
            /* bundled in @forsakringskassan/cypress-config */
            "@forsakringskassan/cypress-axe",
            "cypress-html-validate",
            "mocha-multi-reporters",
        ],
    });

    template.addParameter("code-repo-url", {
        description: "URL to code repository",
        required: true,
        help: "Format: https://example.net/project/repo.git",
        pattern: "https://.*.git",
    });

    template.addParameter("docs-repo-url", {
        description: "URL to repository to deploy documentation to",
        defaultValue: "",
        help: "Format: ssh://user@example.net:project/repo.git",
        required: false,
        pattern: "ssh://.*.git",
    });

    /* install hook to verify application uses the correct template (we cannot put
     * this in the package `prepare` directly as this project is not managed by
     * cloneman and thus fails the check). */
    await template.updateJson("package.json", {
        scripts: {
            prepare: ["cloneman verify", pkg.scripts.prepare].join(" && "),
        },
    });

    /* remove "cloneman build" from the build script, it is used to test the
     * template itself not the user application */
    await template.updateJson("package.json", {
        scripts: {
            build: pkg.scripts.build
                .split(" ")
                .filter((it) => it !== "build:cloneman")
                .join(" "),
            "build:cloneman": undefined,
        },
    });

    /* change the semantic-release preset to the one used by user application
     * instead of publishing cloneman templates */
    await template.updateJson("package.json", {
        release: {
            extends: "@forsakringskassan/semantic-release-config",
        },
    });

    await template.writeFile(
        "CODEOWNERS",
        [
            "# This is a CODEOWNERS file.",
            "# Lines starting with '#' are comments.",
            "# Each line is a file pattern followed by one or more owners.",
            "",
            "# Global owner for the whole repository",
            "#* @username-or-team",
            "",
            "# Example folder-specific owner",
            "#/docs/ @org/doc-team",
        ].join("\n"),
    );

    await template.writeFile("CHANGELOG.md", "");

    /* reference the actions in the template repository (pinned to this
     * version) instead of local actions, so the consumer does not need copies
     * of the actions checked in.
     *
     * The path is the stored path in the template output: unlike `updateJson`
     * and `writeFile`, `replaceInFile` (as of cloneman 1.33.1) resolves paths
     * relative to the output root and does not rename dot-folders. Use
     * ".github/workflows/build.yml" once this is fixed:
     * https://github.com/Forsakringskassan/cloneman/issues/242 */
    const version = await getCurrentVersion();
    await template.replaceInFile(
        "files/_github/workflows/build.yml",
        /uses: \.\/(\.github\/actions\/\S+)/g,
        (_, action) =>
            `uses: Forsakringskassan/vue-lib-template/${action}@v${version}`,
    );

    /* rewrite the repository "renovate.json" config (we want different config
     * for the template repository and for the consumers using the template) */
    await template.updateJson("renovate.json", {
        extends: ["local>npm-packages/renovate-config-fk:lib"],
        packageRules: undefined,
    });
    await template.updateRenovateConfig();
}
