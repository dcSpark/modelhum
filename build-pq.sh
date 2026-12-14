#!/bin/sh
#   sh build-pq.sh
#       compiles client/pq, the libcrux ML-KEM-768 and ML-DSA-65 behind client/src/pq.ts, to
#       WebAssembly, and writes it in base64 into client/src/pq-wasm.ts. Commit what it changes.
#
# The WebAssembly is in a TypeScript file so that Node, Bun and the compiled client all load it
# the same way, with no file to find at run time. It needs rustup, which installs the toolchain
# that client/pq/rust-toolchain.toml names.
set -eu

cd "$(dirname "$0")"
root=$PWD
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Without these, the paths of this machine's folders are in the output, and two machines make
# different files from the same source.
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
export RUSTFLAGS="--remap-path-prefix=$cargo_home=/cargo --remap-path-prefix=$root=/modelhum"

(cd client/pq && cargo build --release --locked --target wasm32-unknown-unknown --target-dir "$work")

wasm="$work/wasm32-unknown-unknown/release/modelhum_pq.wasm"
{
  printf '// Made by build-pq.sh from client/pq. Do not edit: change client/pq and run the script.\n'
  printf 'export const PQ_WASM =\n  "'
  base64 < "$wasm" | tr -d '\n'
  printf '";\n'
} > client/src/pq-wasm.ts

echo "built client/src/pq-wasm.ts ($(wc -c < "$wasm" | tr -d ' ') bytes of WebAssembly)"
