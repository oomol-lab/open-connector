#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")/.."
state="${OOMOL_CONNECT_DATA_DIR:-$PWD/data}/amazon-orders"
mkdir -p "$state"
if [ ! -x "$state/env/bin/python" ]; then
  uv venv --no-project --python 3.13 "$state/env"
fi
uv pip install --python "$state/env/bin/python" --only-binary :all: 'amazon-orders[browser]==6.0.2' 'amazon-auth==1.1.3'
exec "$state/env/bin/python" -I src/providers/amazon_orders/login.py "$state"
