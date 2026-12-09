/**
 * The merged result as a Swedish Markdown report and as JSON.
 */
import { Problem } from "./http.mjs";
import { toJson } from "./results.mjs";

const sortedObject = (entries) => Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)));

/** Returns { markdown, json, counts } for the included templates and their merged result */
export function report({ config, included, shipped, unresolved, ignored, isIgnored }) {
    /* Names in the first scope are shown without it in the diagram */
    const short = (name) => (config.scopes[0] ? name.replace(config.scopes[0], "") : name);
    const names = [...shipped.keys()].sort();
    const unclassified = names.filter((name) => !config.packages[name]);
    const stale = Object.keys(config.packages)
        .filter((name) => !shipped.has(name) && !isIgnored(name))
        .sort();
    const invalid = names.filter(
        (name) => config.packages[name] && !config.areas.some((area) => area.id === config.packages[name].area),
    );
    if (invalid.length > 0) throw new Problem(`Unknown area in config.json for: ${invalid.join(", ")}`);

    const several = included.length > 1;
    const bundled = names.filter((name) => shipped.get(name).via === "bundled").length;
    const inAll = names.filter((name) => shipped.get(name).templates.size === included.length).length;
    const count = (label) => names.filter((name) => shipped.get(name).templates.has(label)).length;
    const today = new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD in local time

    const found = (name) => {
        const { via, hosts } = shipped.get(name);
        if (via === "bundled") return `inbyggt i ${hosts.map(short).sort().join(", ")}`;
        return { lockfile: "lockfil", "release setup": "releasekonfiguration", manual: "manuellt tillagt" }[via];
    };
    const usedBy = (name) => {
        const labels = shipped.get(name).templates;
        return labels.size === included.length ? "alla" : [...labels].sort().join(", ");
    };

    function diagram() {
        const lines = ["```mermaid", "flowchart TB"];
        let id = 0;
        const node = (title, helps) => `        n${id++}["<b>${title}</b><br/>${helps}"]`;
        for (const area of config.areas) {
            const nodes = [];
            const boxes = new Set();
            for (const extra of config.extras.filter((it) => it.area === area.id)) {
                nodes.push(node(extra.name, extra.helps));
            }
            for (const name of names) {
                const entry = config.packages[name];
                if (entry?.area !== area.id || entry.box === false) continue;
                if (!entry.box) nodes.push(node(short(name), entry.helps));
                else if (!boxes.has(entry.box)) {
                    boxes.add(entry.box);
                    const size = names.filter((other) => config.packages[other]?.box === entry.box).length;
                    nodes.push(node(`${entry.box} (${size})`, config.boxes[entry.box]));
                }
            }
            lines.push(`    subgraph ${area.id}["${area.title}"]`, ...nodes, "    end");
        }
        lines.push(`    ${config.areas.map((area) => area.id).join(" --> ")}`);
        lines.push(`    ${config.areas.at(-1).id} -. nya mallversioner .-> ${config.areas[0].id}`);
        lines.push("```");
        return lines.join("\n");
    }

    /** Says how many packages the diagram shows, and which are only in the tables */
    function diagramNote() {
        const hidden = names.filter((name) => config.packages[name]?.box === false);
        const shown = names.length - hidden.length - unclassified.length;
        if (shown === names.length) return `Grafen visar alla ${names.length} paket.`;
        const missing = [];
        if (hidden.length > 0) missing.push(`${hidden.map(short).join(", ")} (finns i tabellerna)`);
        if (unclassified.length > 0) missing.push(`${unclassified.map(short).join(", ")} (se Oklassificerade)`);
        return `Grafen visar ${shown} av ${names.length} paket. Inte med: ${missing.join("; ")}.`;
    }

    function tables() {
        const header = several
            ? ["| Paket | Hjälper till med | Mallar | Hittat via |", "|---|---|---|---|"]
            : ["| Paket | Hjälper till med | Hittat via |", "|---|---|---|"];
        return config.areas
            .map((area) => {
                const rows = names
                    .filter((name) => config.packages[name]?.area === area.id)
                    .map((name) =>
                        several
                            ? `| \`${name}\` | ${config.packages[name].helps} | ${usedBy(name)} | ${found(name)} |`
                            : `| \`${name}\` | ${config.packages[name].helps} | ${found(name)} |`,
                    );
                if (rows.length === 0) return "";
                return [`### ${area.title}`, "", ...header, ...rows].join("\n");
            })
            .filter(Boolean)
            .join("\n\n");
    }

    function templateTable() {
        return [
            "| Mall | Värd | Version | Paket |",
            "|---|---|---|---|",
            ...included.map(
                (t) => `| \`${t.label}\` | ${t.host.id}: ${t.owner}/${t.repo} | ${t.version ?? "–"} | ${count(t.label)} |`,
            ),
        ].join("\n");
    }

    const list = (items) => items.map((item) => `- ${item}`).join("\n");
    const section = (title, items) => (items.length > 0 ? `## ${title}\n\n${list(items)}\n` : "");
    const sources = included.map((t) => `\`${t.label}\` ${t.version ?? ""}`.trim()).join(", ");
    const summary = several
        ? `**De ${included.length} mallarna ger ${names.length} paket från verktygskedjan**, ` +
          `varav ${inAll} används av alla mallar och ${bundled} är inbyggda i andra paket.`
        : `**Ett projekt får ${names.length} paket från verktygskedjan**, varav ${bundled} är inbyggda i andra paket.`;
    const ignoredList = ignored.map((entry) => `\`${entry.endsWith("/") ? `${entry}*` : entry}\``).join(", ");

    const markdown = `<!-- Genererad av generate.mjs, redigera config.json i stället -->

# ${config.title ?? "Verktygskedja"}

Genererad ${today} från ${sources}.

${summary}

${several ? `${templateTable()}\n` : ""}
${diagram()}

${diagramNote()}
Siffran efter en gruppruta är antalet paket i den.
○ = räknas inte som ett eget paket i verktygskedjan, men är en del av upplägget. Pilarna visar en ungefärlig ordning, inte beroenden.

## Paket

${tables()}

${section("Oklassificerade (lägg till i config.json)", unclassified.map((name) => `\`${name}\` (${found(name)})`))}
${section("Finns i config.json men hittas inte längre", stale.map((name) => `\`${name}\``))}
${section("Kunde inte kontrolleras", unresolved)}
## Så räknas det

- Paket i varje malls lockfil, plus de paket som mallens CI-konfiguration nämner (till exempel release-förinställningen) och de som lagts till för hand i config.json.
${ignored.length > 0 ? `- Ignorerade: ${ignoredList}.\n` : ""}- Inbyggda paket hittas via filsökvägar som finns kvar i publicerade byggen. En bundler som inte lämnar några sökvägar skulle dölja dem.
- Bara repon och paket som är publika, eller som de konfigurerade tokens kan läsa, syns.
- Release-paket och inbyggda paket läses från sina senast publicerade versioner.
`.replaceAll(/\n{3,}/g, "\n\n");

    /* The same result as JSON, sorted so that two runs can be compared with diff */
    const json = toJson({
        generated: today,
        templates: included.map((t) => ({
            label: t.label,
            host: t.host.id,
            owner: t.owner,
            repo: t.repo,
            name: t.name,
            version: t.version ?? null,
            packages: count(t.label),
        })),
        packages: sortedObject(
            names.map((name) => {
                const entry = shipped.get(name);
                return [
                    name,
                    {
                        area: config.packages[name]?.area ?? null,
                        foundVia: entry.via,
                        ...(entry.via === "bundled" && { bundledIn: [...entry.hosts].sort() }),
                        templates: sortedObject([...entry.templates].map((label) => [label, entry.versions[label]])),
                    },
                ];
            }),
        ),
        unclassified,
        stale,
        ignored: [...ignored].sort(),
        unresolved,
    });

    const counts = { names: names.length, bundled, unclassified: unclassified.length, stale: stale.length };
    return { markdown, json, counts };
}
