/* This file is managed by @forsakringskassan/vue-lib-template. Changes will be overwritten! */

import path from "node:path";
import { fontDir } from "@fkui/font-default/metadata";
import {
    type Processor,
    Generator,
    extractMarkdownProcessor,
    frontMatterFileReader,
    manifestProcessor,
    vueFileReader,
} from "@forsakringskassan/docs-generator";
import pkg from "../package.json" with { type: "json" };

declare module "@forsakringskassan/docs-generator" {
    interface ExtractedDocsMetadata {
        fkmetaid: string;
    }
}

function teleportTarget(): Processor {
    return {
        after: "generate-docs",
        name: "fkui:teleport",
        async handler(context) {
            context.addTemplateBlock("body:end", "teleport-target", {
                filename: "partials/teleport.html",
            });
        },
    };
}

const docs = new Generator(import.meta.url, {
    site: { name: pkg.name, lang: "sv" },
    outputFolder: path.resolve(import.meta.dirname, "public"),
    exampleFolders: [path.resolve(import.meta.dirname, "../src")],
    setupPath: path.resolve(import.meta.dirname, "src/setup.ts"),
    templateFolders: ["./templates"],
    vendor: [
        { package: "vue", alias: "vue/dist/vue.esm-bundler.js" },
        {
            package: pkg.name,
            alias: path.join(import.meta.dirname, "../dist/esm/index.esm.js"),
        },
        "@fkui/date",
        "@fkui/logic",
        "@fkui/vue",
    ],
    processors: [
        extractMarkdownProcessor({
            outputFolder: path.join(import.meta.dirname, "../dist/docs"),
            version: pkg.version,
            metadata() {
                return {
                    fkmetaid: "00000000-0000-0000-0000-000000000002",
                };
            },
        }),
        manifestProcessor(),
        teleportTarget(),
    ],
});

docs.compileScript("main", "./src/main.js", {
    appendTo: "body",
});

docs.compileStyle("main", "./src/main.scss", {
    appendTo: "head",
});

const styleUrl = new URL(import.meta.resolve(`../dist/esm/style.css`));
docs.compileStyle("lib", styleUrl, {
    appendTo: "head",
});

docs.compileScript("#apimock", "./src/bundle-mocks.ts", {
    appendTo: "none",
});

docs.copyResource("fonts", fontDir);

const mswUrl = new URL(import.meta.resolve("msw/mockServiceWorker.js"));
docs.compileWorker("#mock-service-worker", mswUrl, {
    /* this format must match `docs/src/bunde-mocks.ts`, we use iife over esm
     * until we can properly deploy everywhere (when deployed internally the
     * service worker refused to load due to a redirect 302), if this is changed
     * make sure it runs when deployed internally */
    format: "iife",
});

await docs.build([
    {
        include: ["**/*.md"],
        exclude: ["**/node_modules/**"],
        fileReader: frontMatterFileReader,
    },
    {
        include: ["../src/**/*.vue"],
        fileReader: vueFileReader,
    },
]);
