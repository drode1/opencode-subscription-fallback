#!/usr/bin/env bash
set -euo pipefail

ROOT=$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
CONFIG="$ROOT/.version-bump.json"
MANIFEST="$ROOT/.deploy/version-manifest.py"

: "${GITHUB_SHA:?GITHUB_SHA is required}"
: "${GITHUB_REF_NAME:?GITHUB_REF_NAME is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
: "${GITHUB_SERVER_URL:?GITHUB_SERVER_URL is required}"
: "${GITHUB_TOKEN:?GITHUB_TOKEN is required}"

log() { printf '%s\n' "$*" >&2; }
die() {
	log "Ошибка: $*"
	exit 1
}

cd "$ROOT"
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]] || die 'HEAD не совпадает с проверенным коммитом'
git config user.name 'forgejo-actions[bot]'
git config user.email 'forgejo-actions[bot]@users.noreply.local'

current_version=$(python3 "$MANIFEST" version "$ROOT" "$CONFIG")
next_patch() { python3 "$MANIFEST" next-patch "$ROOT" "$CONFIG"; }

previous_tag=$(git tag --merged "$GITHUB_SHA" --list 'v[0-9]*.[0-9]*.[0-9]*' --sort=-version:refname 2>/dev/null | head -n 1 || true)
release_rationale=''
if [[ -n $previous_tag ]]; then
	release_rationale=$( (git log --reverse --format=%B "${previous_tag}..${GITHUB_SHA}" 2>/dev/null || true) |
		awk '/^(PATCH|MINOR|MAJOR): / && !seen[$0]++')
fi
notes="Автоматический релиз из ${GITHUB_REF_NAME}"
if [[ -n $release_rationale ]]; then
	notes="${release_rationale}"$'\n\n'"${notes}"
fi

tag_commit() {
	local tag=$1
	git ls-remote --tags origin "refs/tags/$tag" "refs/tags/$tag^{}" |
		awk -v plain="refs/tags/$tag" -v peeled="refs/tags/$tag^{}" \
			'$2 == peeled {commit=$1} $2 == plain {raw=$1} END {if (commit != "") print commit; else print raw}'
}

api_base="${GITHUB_SERVER_URL%/}/api/v1/repos/${GITHUB_REPOSITORY}"
create_release() {
	local tag=$1
	local payload body code
	payload=$(TAG="$tag" REF="$GITHUB_REF_NAME" NOTES="$notes" python3 -c \
		'import json, os; tag=os.environ["TAG"]; ref=os.environ["REF"]; notes=os.environ["NOTES"]; print(json.dumps({"tag_name":tag,"target_commitish":ref,"name":"Релиз "+tag,"body":notes}, ensure_ascii=False))')
	body=$(mktemp)
	code=$(curl -sS -o "$body" -w '%{http_code}' \
		--request POST \
		--header "Authorization: token ${GITHUB_TOKEN}" \
		--header 'Content-Type: application/json' \
		--data "$payload" \
		"${api_base}/releases") || {
		rm -f -- "$body"
		return 1
	}

	case "$code" in
	201)
		log "Создан Forgejo Release ${tag}"
		;;
	409)
		if ! curl -fsS --header "Authorization: token ${GITHUB_TOKEN}" \
			"${api_base}/releases/tags/${tag}" |
			python3 -c 'import json, sys; release=json.load(sys.stdin); sys.exit(release.get("tag_name") != sys.argv[1] or release.get("draft") is not False)' "$tag"; then
			cat "$body" >&2 || true
			rm -f -- "$body"
			die "конфликт, но опубликованный релиз ${tag} не найден"
		fi
		log "Forgejo Release ${tag} уже существует"
		;;
	*)
		log "Не удалось создать Forgejo Release ${tag}: HTTP ${code}"
		cat "$body" >&2 || true
		rm -f -- "$body"
		return 1
		;;
	esac
	rm -f -- "$body"
}

publish_release_assets() {
	local tag=$1
	local ref=$2
	local tree out release_json assets_json release_id file name
	tree=$(mktemp -d)
	out=$(mktemp -d)
	release_json=$(mktemp)
	assets_json=$(mktemp)
	trap "rm -rf -- '$tree' '$out' '$release_json' '$assets_json'" EXIT

	git archive "$ref" | tar -x -C "$tree"
	(cd "$tree" && npm pack --ignore-scripts --pack-destination "$out" >/dev/null)
	if [[ -d "$tree/plugins" ]]; then
		python3 - "$tree/plugins" "$out" "$tag" <<'PY'
import os
import sys
import zipfile

plugins, out, tag = sys.argv[1:4]
for name in sorted(os.listdir(plugins)):
    directory = os.path.join(plugins, name)
    if not os.path.isfile(os.path.join(directory, "plugin.toml")):
        continue
    archive = os.path.join(out, f"{name}-opencode-plugin-{tag}.zip")
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for root, dirs, files in os.walk(directory):
            dirs.sort()
            for filename in sorted(files):
                path = os.path.join(root, filename)
                zf.write(path, os.path.relpath(path, plugins))
PY
	fi
	python3 "$ROOT/.deploy/verify-release-assets.py" "$tree" "$out" "$tag"

	curl -fsS --header "Authorization: token ${GITHUB_TOKEN}" \
		"${api_base}/releases/tags/${tag}" -o "$release_json"
	release_id=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["id"])' "$release_json")
	curl -fsS --header "Authorization: token ${GITHUB_TOKEN}" \
		"${api_base}/releases/${release_id}/assets" -o "$assets_json"
	for file in "$out"/*; do
		name=$(basename "$file")
		if ASSET_NAME="$name" python3 - "$assets_json" <<'PY'
import json
import os
import sys

names = {asset.get("name") for asset in json.load(open(sys.argv[1]))}
raise SystemExit(0 if os.environ["ASSET_NAME"] in names else 1)
PY
		then
			log "Актив ${name} уже существует, не перезаписываю"
			continue
		fi
		curl -fsS --request POST \
			--header "Authorization: token ${GITHUB_TOKEN}" \
			--header 'Content-Type: application/octet-stream' \
			--data-binary "@$file" \
			"${api_base}/releases/${release_id}/assets?name=${name}" >/dev/null
		log "Загружен актив ${name}"
	done
	curl -fsS --header "Authorization: token ${GITHUB_TOKEN}" \
		"${api_base}/releases/${release_id}/assets" -o "$assets_json"
	python3 - "$out" "$assets_json" "$tag" <<'PY'
import json
import os
import sys

out, assets_file, tag = sys.argv[1:4]
expected = {name: os.path.getsize(os.path.join(out, name)) for name in os.listdir(out)}
assets = json.load(open(assets_file))
actual = {asset.get("name"): asset.get("size") for asset in assets}
missing = sorted(name for name in expected if name not in actual)
wrong = sorted(name for name, size in expected.items() if name in actual and actual[name] not in (None, size))
if missing or wrong:
    raise SystemExit(f"Ошибка: проверка активов релиза {tag} не пройдена: нет {missing}, размер не совпадает {wrong}")
PY
}

publish_tag() {
	local version=$1
	local ref=$2
	local tag="v${version}"
	local existing
	existing=$(tag_commit "$tag")
	if [[ -n $existing ]]; then
		[[ $existing == "$ref" ]] || die "тег ${tag} уже указывает на другой коммит"
	else
		git tag -a "$tag" "$ref" -m "Релиз ${tag}"
		git push origin "refs/tags/${tag}"
	fi
	create_release "$tag"
	publish_release_assets "$tag" "$ref"
}

# Повторный запуск упавшего release-job может увидеть уже отправленный bump-коммит.
remote_main=$(git ls-remote --exit-code origin refs/heads/main | cut -f1)
if [[ $remote_main != "$GITHUB_SHA" ]]; then
	git fetch --no-tags origin refs/heads/main
	remote_main=$(git rev-parse FETCH_HEAD)
	read -r commit parent extra < <(git rev-list --parents -n 1 "$remote_main")
	subject=$(git show -s --format=%s "$remote_main")
	candidate_version=$(git show "${remote_main}:.version-bump.json" | python3 -c 'import json, sys; print(json.load(sys.stdin)["version"])')
	expected_next=$(next_patch)
	if [[ $commit == "$remote_main" && $parent == "$GITHUB_SHA" && -z ${extra:-} &&
		"$subject" == "Подготовил выпуск v${candidate_version}" &&
		($candidate_version == "$current_version" || $candidate_version == "$expected_next") ]]; then
		publish_tag "$candidate_version" "$remote_main"
		exit 0
	fi
	log 'В main появился другой коммит; пропускаю устаревший выпуск'
	exit 0
fi

current_tag_ref=$(tag_commit "v${current_version}")
if [[ $current_tag_ref == "$GITHUB_SHA" ]]; then
	publish_tag "$current_version" "$GITHUB_SHA"
	exit 0
fi

version=$current_version
if [[ -n $current_tag_ref ]]; then
	version=$(next_patch)
	next_tag_ref=$(tag_commit "v${version}")
	[[ -z $next_tag_ref ]] || die "тег v${version} уже занят"
	"$ROOT/.deploy/bump-version.sh" "$version"
fi

npm run bundle --if-present
npm run bundle:sidecar --if-present
mapfile -d '' -t stage_paths < <(python3 "$MANIFEST" paths "$ROOT" "$CONFIG")
for path in "${stage_paths[@]}"; do
	[[ -e $path ]] || die "не найден файл выпуска: ${path}"
	git add -f -- "$path"
done

release_ref=$GITHUB_SHA
if ! git diff --cached --quiet; then
	# Без [skip ci]: иначе GitHub пропустит и публикацию релиза по зеркальному тегу.
	git commit -m "Подготовил выпуск v${version}"
	release_ref=$(git rev-parse HEAD)
	git push origin "${release_ref}:refs/heads/main"
fi

publish_tag "$version" "$release_ref"
