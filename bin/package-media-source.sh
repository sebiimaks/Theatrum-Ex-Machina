#!/bin/sh

set -eu

# Keep the archive independent of the builder's account, time zone and tar defaults.
unset TAR_OPTIONS
export COPYFILE_DISABLE=1 LC_ALL=C TZ=UTC0

source_script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
source_project_dir=$(CDPATH= cd -- "$source_script_dir/.." && pwd)
source_input_dir=${MEDIA_SOURCE_OUTPUT_DIR:-"$source_project_dir/build/media-sources"}
source_legal_dir=${MEDIA_LEGAL_OUTPUT_DIR:-"$source_project_dir/build/media-legal"}
source_release_input=${1:-"$source_project_dir/release"}
source_platform_suffix=${2:-${MEDIA_SOURCE_PLATFORM_SUFFIX:-}}

if [ "$#" -gt 2 ]; then
  echo "Usage: $0 [release-directory] [platform-suffix]" >&2
  exit 1
fi

case "$source_platform_suffix" in
  '')
    source_archive_suffix=
    ;;
  -*|*-|*--*|*[!a-z0-9-]*)
    echo "Invalid media-source platform suffix: $source_platform_suffix" >&2
    echo "Use lowercase letters, digits, and single hyphens only." >&2
    exit 1
    ;;
  *)
    if [ "${#source_platform_suffix}" -gt 64 ]; then
      echo "Media-source platform suffix is longer than 64 characters." >&2
      exit 1
    fi
    source_archive_suffix="-$source_platform_suffix"
    ;;
esac

mkdir -p "$source_release_input"
source_release_dir=$(CDPATH= cd -- "$source_release_input" && pwd)
source_version=$(node -p 'require(process.argv[1]).version' "$source_project_dir/package.json")
source_archive_name="theatrum-ex-machina-media-source-v$source_version$source_archive_suffix.tar.xz"
source_work_dir=$(mktemp -d "${TMPDIR:-/tmp}/theatrum-ex-machina-source.XXXXXX")
root=${source_archive_name%.tar.xz}

trap 'rm -rf "$source_work_dir"' EXIT HUP INT TERM

set -- "$root/sources/ffmpeg-8.1.4.tar.xz" \
  "$root/sources/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz" \
  "$root/BUILD-MANIFEST.txt" \
  "$root/licenses/GPL-2.0-or-later.txt" \
  "$root/licenses/FFMPEG-LICENSE.md" \
  "$root/licenses/X264-LICENSE.txt" \
  "$root/build-scripts/build-media-tools.sh"

# Stage only the bytes of the listed files. The archive needs no directory
# entries, extended attributes or other filesystem metadata.
for member do
  case "$member" in
    */licenses/*) source_dir=$source_legal_dir ;;
    */build-scripts/*) source_dir=$source_script_dir ;;
    *) source_dir=$source_input_dir ;;
  esac
  source_file="$source_dir/${member##*/}"
  if [ -L "$source_file" ] || [ ! -f "$source_file" ]; then
    echo "Missing or linked corresponding-source input: ${member##*/}" >&2
    echo "Run npm run media:build first." >&2
    exit 1
  fi
  mkdir -p "$source_work_dir/${member%/*}"
  cat "$source_file" > "$source_work_dir/$member"
  chmod 644 "$source_work_dir/$member"
done

(
  cd "$source_work_dir"
  chmod 755 "$root/build-scripts/build-media-tools.sh"
  touch -t 200001010000.00 "$@"

  case "$(tar --version)" in
    bsdtar*)
      set -- --uid 0 --gid 0 --no-mac-metadata --no-xattrs --no-acls --no-fflags "$@"
      ;;
    *"GNU tar"*)
      set -- --owner=0 --group=0 "$@"
      ;;
    *)
      echo "Media-source packaging requires BSD tar or GNU tar." >&2
      exit 1
      ;;
  esac
  tar -cJf archive.tar.xz --format=ustar --numeric-owner --no-recursion "$@"
  mv archive.tar.xz "$source_release_dir/$source_archive_name"
)

echo "Created corresponding-source archive: $source_release_dir/$source_archive_name"
