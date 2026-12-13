"""Offline contract tests with synthetic order pages."""
import unittest

from amazonorders.exception import AmazonOrdersEntityError
from parse import history, parse

NUMBER = "123-4567890-1234567"
ORDER = f"""
    <span data-component="orderId">Order # {NUMBER}</span>
    <span data-component="orderDate">December 12, 2026</span>
    <div class="yohtmlc-order-total"><span class="value">$24.00</span></div>
    <div data-component="purchasedItems">
        <div class="a-fixed-left-grid">
            <span data-component="itemTitle"><a href="/dp/B000000001/ref=tracking">Test beans</a></span>
            <span class="od-item-view-qty">2</span>
            <div data-component="unitPrice"><span class="a-text-price"><span>$12.00</span></span></div>
        </div>
    </div>
    <span>Private address</span>
"""
FILTER = """
    <select name="timeFilter">
        <option value="year-2026" selected>2026</option>
        <option value="year-2020">2020</option>
    </select>
"""


class OrderPages(unittest.TestCase):
    def test_detail(self):
        html = f'<div id="orderDetails">{ORDER}</div>'
        order = parse(html, ["detail", NUMBER])
        self.assertEqual(order["orderId"], NUMBER)
        self.assertEqual(order["purchaseDate"], "2026-12-12")
        self.assertEqual(order["items"], [dict(name="Test beans", quantity=2, price=12,
                                               url="https://www.amazon.ca/dp/B000000001")])
        self.assertNotIn("Private", str(order))
        with self.assertRaises(ValueError):
            parse(html, ["detail", "321-7654321-7654321"])

    def test_pagination(self):
        cards = FILTER + f'<div class="order-card">{ORDER}</div>'
        for query in ("page=1", "startIndex=10"):
            html = cards + f'<ul class="a-pagination"><li class="a-last"><a href="?{query}">Next</a></li></ul>'
            result = history(html, 2026, 0)
            self.assertEqual(result["availableYears"], [2026, 2020])
            self.assertEqual(result["nextCursor"], "10")
            with self.assertRaises(ValueError):
                history(html, 2026, 10)

    def test_grand_total_is_not_a_purchase_field(self):
        card = ORDER.replace('class="yohtmlc-order-total"', 'class="unavailable"')
        page = FILTER + f'<div class="order-card">{card}</div>'
        result = history(page, 2026, 0)
        self.assertEqual(result["orders"][0]["items"][0]["price"], 12)
        with self.assertRaises(AmazonOrdersEntityError):
            history(page.replace(NUMBER, ""), 2026, 0)

    def test_legacy_digital_order_requires_linked_ids(self):
        digital_id = "D01-1111111-2222222"
        detail = ORDER.replace(NUMBER, digital_id)
        html = f'<div id="orderDetails">{detail}</div>'
        with self.assertRaises(ValueError):
            parse(html, ["detail", NUMBER])
        linked = html + f'<a href="?orderId={digital_id}&amp;shellOrderId={NUMBER}">receipt</a>'
        self.assertEqual(parse(linked, ["detail", NUMBER])["orderId"], NUMBER)

    def test_digital_product_links(self):
        html = f'<div id="orderDetails">{ORDER}</div>'
        video = "https://www.primevideo.com/detail/video.id-1234"
        html = html.replace("/dp/B000000001/ref=tracking", video + "?ref_=private")
        self.assertEqual(parse(html, ["detail", NUMBER])["items"][0]["url"], video)
        other = html.replace("www.primevideo.com", "untrusted.example")
        self.assertIsNone(parse(other, ["detail", NUMBER])["items"][0]["url"])

    def test_confirmed_empty_year(self):
        page = FILTER + '<div class="js-yo-container"><span class="num-orders">0 orders</span></div>'
        result = history(page, 2026, 0)
        self.assertEqual(result["orders"], [])
        self.assertIsNone(result["nextCursor"])
        with self.assertRaises(ValueError):
            history(page, 2020, 0)
        with self.assertRaises(ValueError):
            history("<form>Sign in</form>", 2026, 0)


if __name__ == "__main__":
    unittest.main()
