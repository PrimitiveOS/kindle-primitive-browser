#!/bin/sh
# The shared crates must not name a device. Their paths, fonts and hardware belong to the device crate
# (kb-kindle) and the computer driver (kb-desktop). Comments may explain the device; code may not.
# Exit status 1 lists each offending line.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SHARED="kb-platform kb-net kb-js kb-engine kb-app"
PATTERN='/mnt/us|/var/tmp|/proc/|/sys/|/dev/fb|fbink|FBInk|MXCFB|lipc|Kindle|GC16|GL16|REAGL'

status=0
for crate in $SHARED; do
    # Lines whose first non-blank characters are "//" are comments and are skipped.
    hits=$(grep -rnE "$PATTERN" "$ROOT/crates/$crate/src" --include='*.rs' --include='*.js' \
        | grep -vE '^[^:]+:[0-9]+:[[:space:]]*//' || true)
    if [ -n "$hits" ]; then
        echo "device names in shared crate $crate:"
        echo "$hits" | sed "s#$ROOT/##"
        status=1
    fi
done

if [ "$status" -eq 0 ]; then
    echo "layering: shared crates name no device ($SHARED)"
fi
exit "$status"
