#!/bin/sh
set -eu
printf '%s\n' '{}' | sh "$(dirname "$0")/modelhum.sh" notice hook
