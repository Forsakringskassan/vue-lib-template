#!/usr/bin/env bash
# Förbereder ett repo för att publicera ett npm-paket med den återanvändbara
# workflowen npm-release.yaml (semantic-release + npm trusted publishing).
#
# Användning:
#   ./forbered-npm-bibliotek.sh <repo>            # t.ex. vue-foo-lib
#   ./forbered-npm-bibliotek.sh <repo> --docs     # även GitHub Pages för dokumentation
#   DRY_RUN=1 ./forbered-npm-bibliotek.sh <repo>  # visa vad som skulle göras, ändra ingenting
#
# Steg (steg som redan är gjorda hoppas över, skriptet kan köras om):
#   1. Publicerar platshållarversionen 0.0.0 om paketet inte finns på npm.
#      Trusted publishing kan bara konfigureras för paket som redan finns.
#      Första riktiga releasen blir 1.0.0 (semantic-release utgår från git-taggar).
#   2. Konfigurerar trusted publishing för .github/workflows/release.yml.
#   3. Kontrollerar RELEASE_APP_ID/RELEASE_APP_KEY och ger release-appen
#      åtkomst till repot.
#   4. Skapar en ruleset för standardgrenen där release-appen får gå förbi
#      skyddet (semantic-release pushar release-commit till standardgrenen).
#      Finns det redan regler ändras de inte, då kontrolleras bara att appen
#      får gå förbi dem.
#   5. Med --docs: skapar grenen gh-pages och aktiverar GitHub Pages.
#
# Kräver: gh, jq, npm med kommandot "npm trust" (npm 11).
#
# Miljövariabler:
#   GH_TOKEN          PAT med admin-rättigheter i organisationen. Att ge appen
#                     åtkomst till repot (steg 3) kräver en classic PAT (repo,
#                     admin:org), fine-grained PAT stöds inte av det API:et.
#                     Utelämnas den används befintlig inloggning i gh.
#   NPM_TOKEN         npm-token med publiceringsrätt i scopet. Utelämnas den
#                     används befintlig inloggning i npm. "npm trust" kräver 2FA
#                     på kontot och fungerar inte med granular tokens som
#                     kringgår 2FA: npm frågar efter en engångskod.
#   ORG               Organisation, standard Forsakringskassan.
#   WORKFLOW          Release-workflow, standard release.yml.
#   REQUIRED_REVIEWS  Antal godkännanden som krävs i en ny ruleset, standard 1.
#   DRY_RUN           Satt till något: visa ändringar utan att göra dem.

set -euo pipefail

ORG="${ORG:-Forsakringskassan}"
WORKFLOW="${WORKFLOW:-release.yml}"
REQUIRED_REVIEWS="${REQUIRED_REVIEWS:-1}"
DRY_RUN="${DRY_RUN:-}"
NPM_REGISTRY="https://registry.npmjs.org/"

REPO=""
DOCS=""
for arg in "$@"; do
  case "$arg" in
    --docs) DOCS=1 ;;
    -h|--help) sed -n '2,/^$/s/^# \{0,1\}//p' "$0"; exit 0 ;;
    -*) echo "Okänd flagga: $arg" >&2; exit 1 ;;
    *) REPO="$arg" ;;
  esac
done
if [ -z "$REPO" ]; then
  echo "Användning: $0 <repo> [--docs]   (--help för mer information)" >&2
  exit 1
fi
R="$ORG/$REPO"

WARNINGS=0
step() { echo >&2; echo "$*" >&2; }
ok()   { echo "  ✓ $*" >&2; }
warn() { echo "  ! $*" >&2; WARNINGS=$((WARNINGS + 1)); }
die()  { echo "Fel: $*" >&2; exit 1; }

# Kör kommandot, eller skriv bara ut det om DRY_RUN är satt.
run() {
  if [ -n "$DRY_RUN" ]; then
    echo "  [dry-run] $*" >&2
  else
    "$@"
  fi
}

# --- Förutsättningar ---------------------------------------------------------

for cmd in gh jq npm; do
  command -v "$cmd" >/dev/null || die "$cmd saknas"
done
npm trust --help >/dev/null 2>&1 \
  || die "npm $(npm --version) saknar kommandot \"npm trust\", uppdatera npm"
gh auth status >/dev/null 2>&1 || die "gh är inte inloggad (sätt GH_TOKEN)"

# npm körs i en tom katalog så att ingen .npmrc i projektet påverkar, och
# scopets registry tvingas till npmjs.org (det kan vara satt till ett internt
# registry i användarens .npmrc).
WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT
NPM_ARGS=(--registry "$NPM_REGISTRY")
if [ -n "${NPM_TOKEN:-}" ]; then
  printf '//registry.npmjs.org/:_authToken=%s\n' "$NPM_TOKEN" > "$WORKDIR/.npmrc"
  NPM_ARGS+=(--userconfig "$WORKDIR/.npmrc")
fi
npm_() { (cd "$WORKDIR" && npm "${NPM_ARGS[@]}" "$@"); }

# gh api skriver ut felsvaret även vid fel, så felkoden måste kontrolleras.
repo_json="$(gh api "repos/$R")" || die "hittar inte repot $R"
REPO_ID="$(jq -r .id <<< "$repo_json")"
VISIBILITY="$(jq -r .visibility <<< "$repo_json")"
DEFAULT_BRANCH="$(jq -r .default_branch <<< "$repo_json")"

pkg_json="$(gh api "repos/$R/contents/package.json?ref=$DEFAULT_BRANCH" \
  -H 'Accept: application/vnd.github.raw')" \
  || die "hittar inte package.json på $DEFAULT_BRANCH i $R"
PKG="$(jq -r '.name // empty' <<< "$pkg_json")"
[ -n "$PKG" ] || die "package.json i $R saknar name"
case "$PKG" in
  @*/*) NPM_ARGS+=("--${PKG%%/*}:registry=$NPM_REGISTRY") ;;
esac

echo "Repo:    $R ($VISIBILITY, standardgren $DEFAULT_BRANCH)" >&2
echo "Paket:   $PKG" >&2
[ -n "$DRY_RUN" ] && echo "DRY_RUN: inga ändringar görs" >&2

if [ "$VISIBILITY" != "public" ]; then
  warn "repot är $VISIBILITY: release-workflowen slår på npm provenance, som bara stöds för publika repon"
fi
if ! gh api "repos/$R/contents/.github/workflows/$WORKFLOW?ref=$DEFAULT_BRANCH" >/dev/null 2>&1; then
  warn ".github/workflows/$WORKFLOW finns inte på $DEFAULT_BRANCH ännu (trusted publishing konfigureras ändå)"
fi

# --- 1. Paketet på npm -------------------------------------------------------

step "1. Paketet $PKG på npm"
if out="$(npm_ view "$PKG" name 2>&1)"; then
  ok "finns redan"
elif grep -q E404 <<< "$out"; then
  mkdir -p "$WORKDIR/placeholder"
  jq -n --arg name "$PKG" --arg url "git+https://github.com/$R.git" '{
    name: $name,
    version: "0.0.0",
    description: "Platshållare, riktiga versioner publiceras från GitHub Actions.",
    repository: { type: "git", url: $url }
  }' > "$WORKDIR/placeholder/package.json"
  printf '# %s\n\nPlatshållare, riktiga versioner publiceras från GitHub Actions.\n' \
    "$PKG" > "$WORKDIR/placeholder/README.md"
  (cd "$WORKDIR/placeholder" && run npm "${NPM_ARGS[@]}" publish --access public)
  run npm_ deprecate "$PKG@0.0.0" "Platshållare, använd en senare version"
  ok "platshållaren 0.0.0 publicerad"
else
  die "kunde inte läsa $PKG från npm: $out"
fi

# --- 2. Trusted publishing ---------------------------------------------------

step "2. Trusted publishing ($R, $WORKFLOW)"
if ! trust="$(npm_ trust list "$PKG" --json 2>/dev/null)"; then
  # Utan behörighet (E401) eller om paketet inte finns (bara vid DRY_RUN,
  # då platshållaren inte publicerades) går befintlig konfiguration inte att läsa.
  if [ -z "$DRY_RUN" ]; then
    die "kunde inte läsa trusted publishing för $PKG: logga in med \"npm login\" (2FA krävs) eller sätt NPM_TOKEN"
  fi
  warn "kunde inte läsa befintlig konfiguration"
  trust=""
fi
if grep -qiF "$R" <<< "$trust" && grep -qF "$WORKFLOW" <<< "$trust"; then
  ok "redan konfigurerat"
elif [ -n "$trust" ] && [ "$trust" != "[]" ] && [ "$trust" != "{}" ]; then
  # npm tillåter bara en konfiguration per paket.
  warn "paketet har redan en annan konfiguration, ändras inte:"
  echo "$trust" | sed 's/^/      /' >&2
  warn "ta bort den med \"npm trust list $PKG\" och \"npm trust revoke $PKG --id=<id>\" och kör om"
else
  run npm_ trust github "$PKG" --repo "$R" --file "$WORKFLOW" --allow-publish --yes
  ok "konfigurerat"
fi

# --- 3. Release-appen --------------------------------------------------------

step "3. Release-appen"
APP_ID="$(gh api "repos/$R/actions/variables/RELEASE_APP_ID" --jq .value 2>/dev/null)" \
  || APP_ID="$(gh api "repos/$R/actions/organization-variables" --paginate \
      --jq '.variables[] | select(.name == "RELEASE_APP_ID") | .value' 2>/dev/null)" \
  || APP_ID=""
if gh api "repos/$R/actions/secrets/RELEASE_APP_KEY" >/dev/null 2>&1 \
  || gh api "repos/$R/actions/organization-secrets" --paginate \
      --jq '.secrets[].name' 2>/dev/null | grep -qx RELEASE_APP_KEY; then
  ok "RELEASE_APP_KEY finns"
else
  warn "hemligheten RELEASE_APP_KEY är inte tillgänglig för repot (repo eller organisation)"
fi

if [ -z "$APP_ID" ]; then
  warn "variabeln RELEASE_APP_ID är inte tillgänglig för repot, hoppar över appens åtkomst och ruleset"
else
  ok "RELEASE_APP_ID finns (app $APP_ID)"
  inst="$(gh api "orgs/$ORG/installations" --paginate \
    --jq ".installations[] | select(.app_id == $APP_ID) | {id, repository_selection}" \
    2>/dev/null | head -n 1)" || inst=""
  if [ -z "$inst" ]; then
    warn "appen $APP_ID är inte installerad i $ORG (eller saknar token rätt att se installationer)"
  elif [ "$(jq -r .repository_selection <<< "$inst")" = "all" ]; then
    ok "appen är installerad för alla repon"
  else
    INST_ID="$(jq -r .id <<< "$inst")"
    if gh api "user/installations/$INST_ID/repositories" --paginate \
        --jq '.repositories[].id' 2>/dev/null | grep -qx "$REPO_ID"; then
      ok "appen har redan åtkomst till repot"
    else
      run gh api -X PUT "user/installations/$INST_ID/repositories/$REPO_ID" >/dev/null
      ok "appen har fått åtkomst till repot"
    fi
  fi
fi

# --- 4. Skydd av standardgrenen ----------------------------------------------

step "4. Skydd av $DEFAULT_BRANCH"
if [ -n "$APP_ID" ]; then
  if gh api "repos/$R/branches/$DEFAULT_BRANCH/protection" >/dev/null 2>&1; then
    warn "$DEFAULT_BRANCH har klassiskt grenskydd: kontrollera manuellt att appen får pusha"
  fi
  rules="$(gh api "repos/$R/rules/branches/$DEFAULT_BRANCH" --paginate \
    --jq '.[] | "\(.ruleset_source_type) \(.ruleset_id)"' 2>/dev/null | sort -u)" || rules=""
  if [ -z "$rules" ]; then
    ruleset="$(jq -n --argjson app "$APP_ID" --argjson reviews "$REQUIRED_REVIEWS" '{
      name: "Skydda standardgrenen",
      target: "branch",
      enforcement: "active",
      conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
      bypass_actors: [
        { actor_id: $app, actor_type: "Integration", bypass_mode: "always" }
      ],
      rules: [
        { type: "deletion" },
        { type: "non_fast_forward" },
        { type: "pull_request", parameters: {
            required_approving_review_count: $reviews,
            dismiss_stale_reviews_on_push: false,
            require_code_owner_review: false,
            require_last_push_approval: false,
            required_review_thread_resolution: false
        } }
      ]
    }')"
    run gh api -X POST "repos/$R/rulesets" --input - <<< "$ruleset" >/dev/null
    ok "ruleset skapad, appen får gå förbi den"
  else
    while read -r source_type id; do
      case "$source_type" in
        Organization) path="orgs/$ORG/rulesets/$id" ;;
        *) path="repos/$R/rulesets/$id" ;;
      esac
      if ! detail="$(gh api "$path" 2>/dev/null)"; then
        warn "kunde inte läsa ruleset $id ($source_type), kontrollera manuellt"
        continue
      fi
      name="$(jq -r .name <<< "$detail")"
      if jq -e --argjson app "$APP_ID" \
          'any(.bypass_actors[]?; .actor_type == "Integration" and .actor_id == $app)' \
          <<< "$detail" >/dev/null; then
        ok "appen får gå förbi \"$name\" ($source_type)"
      else
        warn "appen får inte gå förbi \"$name\" ($source_type $id), lägg till den som bypass actor"
      fi
    done <<< "$rules"
  fi
else
  warn "hoppar över, RELEASE_APP_ID saknas"
fi

# --- 5. GitHub Pages ---------------------------------------------------------

if [ -n "$DOCS" ]; then
  step "5. GitHub Pages"
  if gh api "repos/$R/branches/gh-pages" >/dev/null 2>&1; then
    ok "grenen gh-pages finns"
  elif [ -n "$DRY_RUN" ]; then
    echo "  [dry-run] skapa grenen gh-pages (utan historik, bara .nojekyll)" >&2
  else
    # Grenen skapas utan historik via API:et, så att ingen lokal klon behövs.
    tree="$(gh api -X POST "repos/$R/git/trees" --jq .sha --input - <<< \
      '{"tree":[{"path":".nojekyll","mode":"100644","type":"blob","content":"\n"}]}')"
    commit="$(jq -n --arg tree "$tree" \
      '{message: "chore: skapa gh-pages", tree: $tree, parents: []}' \
      | gh api -X POST "repos/$R/git/commits" --jq .sha --input -)"
    jq -n --arg sha "$commit" '{ref: "refs/heads/gh-pages", sha: $sha}' \
      | gh api -X POST "repos/$R/git/refs" --input - >/dev/null
    ok "grenen gh-pages skapad"
  fi

  if pages="$(gh api "repos/$R/pages" 2>/dev/null)"; then
    branch="$(jq -r '.source.branch // empty' <<< "$pages")"
    if [ "$branch" = "gh-pages" ]; then
      ok "GitHub Pages publicerar från gh-pages: $(jq -r .html_url <<< "$pages")"
    else
      warn "GitHub Pages är redan aktiverat men publicerar inte från gh-pages (${branch:-workflow}), ändras inte"
    fi
  else
    run gh api -X POST "repos/$R/pages" --input - <<< \
      '{"source":{"branch":"gh-pages","path":"/"}}' >/dev/null
    ok "GitHub Pages aktiverat från gh-pages"
  fi
fi

# --- Sammanfattning ----------------------------------------------------------

echo >&2
if [ "$WARNINGS" -gt 0 ]; then
  echo "Klart med $WARNINGS varning(ar), se ! ovan." >&2
else
  echo "Klart. Nästa release från $WORKFLOW publiceras via trusted publishing." >&2
fi
