# Amazon.ca Orders for OpenConnector

Read Amazon.ca purchases by year and order, with product names, quantities, prices and links.

## Setup

This provider is disabled by default. In a single-user Node.js deployment, set `OOMOL_CONNECT_ENABLE_AMAZON_ORDERS=1` in the server environment and restart the host. Only enable it for trusted callers. The provider uses a single local account or data source shared by all callers with access to its actions. Restrict runtime tokens to the actions each caller needs.

Install Chrome and [uv](https://docs.astral.sh/uv/). From the host checkout, run `sh scripts/amazon-orders-login.sh`. It creates a Python 3.13 environment with pinned Amazon libraries and opens Chrome for sign-in. Complete the prompts yourself. Run the helper again if the session expires.

The helper and server must share the same `OOMOL_CONNECT_DATA_DIR` (default `./data`). Keep `amazon-orders/session.json` private. This provider requests Amazon.ca pages on demand and keeps no purchase database. Amazon can change the page format.

To test the HTML parser offline after setup, run `data/amazon-orders/env/bin/python -B src/providers/amazon_orders/test_parse.py` with the default data directory.

## First request

Try this read on a default local installation. If you configured runtime authentication, include your bearer token.

```sh
curl -sS -X POST http://127.0.0.1:3000/v1/actions/amazon_orders.list_orders \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

The first page defaults to the current year in Toronto. For a full history, loop over `availableYears`. Pass `year` and the previous page’s `nextCursor` as `cursor` until it is null. For incremental reads, revisit recent pages and deduplicate by `orderId` in your own consumer.

Call `get_order` with an `orderId` to retrieve the item prices in CAD when the list omits them. Missing prices or product links are null. Purchase dates use `YYYY-MM-DD`. Tax breakdowns and return tracking are outside the scope of these actions.
