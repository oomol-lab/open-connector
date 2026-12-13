"""Parse a single response from OpenConnector. Never fetch or persist pages."""
import json
import logging
import os
import re
import sys
from html import unescape
from urllib.parse import parse_qs, urljoin, urlsplit

from amazonauth.util import select_one
from amazonorders.conf import AmazonOrdersConfig
from amazonorders.orders import AmazonOrders
from bs4 import BeautifulSoup

logging.disable(logging.CRITICAL)
# Amazon omits the grand total on some older cards. Validate only purchase fields below.
config = AmazonOrdersConfig(config_path=os.devnull, data={"domain": "amazon.ca", "warn_on_missing_required_field": True})
site = config.constants.BASE_URL


def product_url(item):
    if item.asin:
        return f"{site}/dp/{item.asin}"
    if item.link:
        link = urlsplit(urljoin(site, item.link))
        if link.hostname in ("primevideo.com", "www.primevideo.com") and re.fullmatch(r"/detail/[\w.-]+/?", link.path):
            return "https://www.primevideo.com" + link.path
        if link.hostname in ("amazon.ca", "www.amazon.ca") and link.path.startswith(("/dp/", "/gp/product/", "/product/")):
            return site + link.path
    return None


def purchase(order):
    if not order.order_number or not order.order_placed_date:
        raise ValueError("Missing order identity")
    if any(not (item.title or "").strip() for item in order.items):
        raise ValueError("Missing product name")
    return {
        "orderId": order.order_number,
        "purchaseDate": order.order_placed_date.isoformat(),
        "url": f"{config.constants.ORDER_DETAILS_URL}?orderID={order.order_number}",
        "items": [
            {"name": item.title.strip(), "quantity": item.quantity or 1,
             "price": item.price, "url": product_url(item)}
            for item in order.items
        ],
    }


def history(html, year, offset):
    page = BeautifulSoup(html, config.bs4_parser)
    years = {int(tag["value"][5:]) for tag in page.select('select[name="timeFilter"] option[value]')
             if re.fullmatch(r"year-\d{4}", tag["value"])}
    selected = page.select_one('select[name="timeFilter"] option[selected]')
    if year not in years or (selected and selected.get("value") != f"year-{year}"):
        raise ValueError("Unexpected year")
    orders = AmazonOrders.parse_orders(html, config, start_index=offset)
    link = select_one(page, config.selectors.NEXT_PAGE_LINK_SELECTOR)
    count_tag = select_one(page, config.selectors.ORDER_HISTORY_COUNT_SELECTOR)
    count = config.constants.parse_count(count_tag.text) if count_tag else None
    cursor = None
    if link:
        query = parse_qs(urlsplit(link["href"]).query)
        size = config.constants.ORDER_HISTORY_PAGE_SIZE
        cursor = str(offset + size)
        if not orders or not ("startIndex" in query or "page" in query):
            raise ValueError("Missing page number")
        next_page = str(offset // size + 1)
        if ("startIndex" in query and query["startIndex"] != [cursor]) or ("page" in query and query["page"] != [next_page]):
            raise ValueError("Unexpected pagination")
    elif count is not None and count > offset + len(orders):
        raise ValueError("Missing continuation")
    return {"year": year, "availableYears": sorted(years, reverse=True), "nextCursor": cursor,
            "orders": [purchase(o) for o in orders if not o.cancelled]}


def parse(html, args):
    if args[0] == "history":
        return history(html, int(args[1]), int(args[2]))
    order = AmazonOrders.parse_order(html, config)
    if order.cancelled:
        return {"error": "cancelled"}
    if not order.order_number or not order.items:
        raise ValueError("Incomplete or mismatched order")
    result = purchase(order)
    if order.order_number != args[1]:
        # Older digital purchases can have a retail ID in history and a digital ID
        # on the receipt. Require Amazon to explicitly associate the two.
        pair = f"orderId={order.order_number}&shellOrderId={args[1]}"
        if not order.order_number.startswith("D") or pair not in unescape(html):
            raise ValueError("Mismatched order")
        result["orderId"] = args[1]
    return result


if __name__ == "__main__":
    html = sys.stdin.read()
    try:
        result = parse(html, sys.argv[1:])
    except Exception:
        page = BeautifulSoup(html, config.bs4_parser)
        result = {"error": "signin" if page.select_one('form[name="signIn"], #ap_email, #ap_password') else "unreadable"}
    print(json.dumps(result, allow_nan=False))
