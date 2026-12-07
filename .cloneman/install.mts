import { type InstallContext } from "cloneman";

/**
 * GitHub workflows managed by the template. Both these and the `Jenkinsfile`
 * are installed, the application ignores the ones it does not use.
 */
const githubWorkflows = [
    ".github/workflows/build.yml",
    ".github/workflows/docs.yml",
    ".github/workflows/lint.yml",
    ".github/workflows/release.yml",
];

/**
 * The default renovate preset is only available internally, repositories on
 * GitHub use the public preset instead. The managed workflows are kept
 * up-to-date by the template so renovate should not touch them.
 */
async function configureRenovate(context: InstallContext): Promise<void> {
    const repoUrl = context.getParameter("code-repo-url");
    if (!repoUrl.startsWith("https://github.com/")) {
        return;
    }
    await context.updateJsonFile("renovate.json", {
        extends: ["local>forsakringskassan/renovate-config"],
        packageRules: [
            {
                description:
                    "use feat as commit type for major dependency updates",
                matchUpdateTypes: ["major"],
                semanticCommitType: "feat",
            },
            {
                description:
                    "use fix as commit type for other dependency updates",
                matchUpdateTypes: ["minor", "patch"],
                semanticCommitType: "fix",
            },
            {
                description: "workflows are managed by vue-lib-template",
                matchManagers: ["github-actions"],
                matchFileNames: githubWorkflows,
                enabled: false,
            },
        ],
    });
}

async function updatePackagejson(context: InstallContext): Promise<void> {
    const { getParameter, updateJsonFile } = context;

    /* write repository url to "package.json" */
    const repoUrl = getParameter("code-repo-url");
    await updateJsonFile("package.json", {
        repository: {
            type: "git",
            url: `git+${repoUrl}`,
        },
    });
}

/**
 * Update placeholder names with the real application name (from `package.json`)
 */
async function updatePackageName(context: InstallContext): Promise<void> {
    const { getApplicationName, replaceInFile } = context;
    const scopedName = getApplicationName();
    const placeholder = /"@forsakringskassan\/vue-lib-template(\/[^"]+)?"/g;
    const filenames = [
        "cypress/tsconfig.json",
        "docs/index.md",
        "etc/lib.api.md",
        "etc/selectors.api.md",
        "src/components/guide/cat-info/examples/cat-info-example.vue",
        "src/components/guide/cat-info/examples/cat-info-live-example.vue",
        "tsconfig.cypress.json",
        "tsconfig.lib.json",
        "tsconfig.selectors.json",
    ];
    for (const filename of filenames) {
        await replaceInFile(filename, placeholder, (_, subpath = "") => {
            return `"${scopedName}${subpath}"`;
        });
    }
}

/**
 * Enable deployment of documentation if a documentation url is provided
 */
async function enableDeployDocs(context: InstallContext): Promise<void> {
    const { getParameter, replaceInFile } = context;
    const url = getParameter("docs-repo-url");
    if (url === "") {
        return;
    }
    await replaceInFile("Jenkinsfile", /deploy:/, "false", "true");
    await replaceInFile("Jenkinsfile", /repositoryUrl:/, "null", `"${url}"`);
}

export async function install(context: InstallContext): Promise<void> {
    /*
     * This file rename was made in version 1.9.x and should be removed in a future major version
     * https://github.com/Forsakringskassan/vue-lib-template/pull/109
     */
    await context.renameFile("src/mocks/index.mts", "src/mocks/index.ts", {
        graceful: true,
    });

    await updatePackagejson(context);
    await updatePackageName(context);
    await enableDeployDocs(context);
    await configureRenovate(context);
}
