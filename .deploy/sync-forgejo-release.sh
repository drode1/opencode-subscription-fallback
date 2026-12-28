#!/usr/bin/env bash
set -euo pipefail

: "${FORGEJO_TOKEN:?FORGEJO_TOKEN is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"

tag=${1:-}
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
	echo 'Expected a vX.Y.Z tag' >&2
	exit 1
}

api="https://git.eremezov.ru/api/v1/repos/e.remezov/${GITHUB_REPOSITORY#*/}"

forgejo() {
	curl --fail --silent --show-error -H "Authorization: token $FORGEJO_TOKEN" "$@"
}

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

# The Forgejo repository is a pull mirror: the tag arrives only after a sync.
revision=$(gh api "repos/$GITHUB_REPOSITORY/commits/$tag" --jq .sha)
forgejo -X POST "$api/mirror-sync" >/dev/null
for attempt in {1..60}; do
	mirrored=$(forgejo "$api/tags/$tag" 2>/dev/null | jq -r .commit.sha) || mirrored=''
	[[ $mirrored == "$revision" ]] && break
	if ((attempt == 60)); then
		echo "Forgejo tag $tag does not match $revision after mirror sync" >&2
		exit 1
	fi
	sleep 5
done

gh release view "$tag" --repo "$GITHUB_REPOSITORY" --json body --jq .body >"$work/body"
if release=$(forgejo "$api/releases/tags/$tag" 2>/dev/null); then
	release_id=$(jq -r .id <<<"$release")
	jq -n --rawfile body "$work/body" '{body: $body}' |
		forgejo -X PATCH -H 'Content-Type: application/json' --data-binary @- \
			"$api/releases/$release_id" >/dev/null
else
	release_id=$(jq -n --arg tag "$tag" --rawfile body "$work/body" \
		'{tag_name: $tag, name: $tag, body: $body}' |
		forgejo -X POST -H 'Content-Type: application/json' --data-binary @- "$api/releases" |
		jq -r .id)
fi

mkdir "$work/assets"
gh release download "$tag" --repo "$GITHUB_REPOSITORY" --dir "$work/assets"
existing=$(forgejo "$api/releases/$release_id/assets" | jq -r '.[].name')
for asset in "$work/assets"/*; do
	name=${asset##*/}
	if grep -Fqx -- "$name" <<<"$existing"; then
		echo "Asset already present: $name"
		continue
	fi
	echo "Uploading asset: $name"
	forgejo -X POST -F "attachment=@$asset" \
		"$api/releases/$release_id/assets?name=$(jq -rn --arg name "$name" '$name|@uri')" >/dev/null
done

echo "Mirrored $tag to Forgejo"
