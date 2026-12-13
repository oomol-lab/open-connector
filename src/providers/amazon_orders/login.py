"""Authorize a single Amazon.ca account without using the user's browser profile."""
import json
import logging
import os
import sys
import tempfile
from pathlib import Path

from amazonauth.contrib.browser.playwright import PlaywrightBrowserLogin
from amazonorders.conf import AmazonOrdersConfig
from amazonorders.session import AmazonSession


def login(directory):
    config = AmazonOrdersConfig(config_path=str(directory / "login.yml"), data={"domain": "amazon.ca"})
    session = AmazonSession(config=config, persist_cookies=False)
    try:
        print("Sign in to Amazon.ca in the Chrome window.", flush=True)
        PlaywrightBrowserLogin(session).login(timeout=1200)
        cookies = [
            dict(name=c.name, value=c.value, path=c.path, expires=c.expires)
            for c in session.session.cookies
            if c.domain.lstrip(".") in ("amazon.ca", "www.amazon.ca")
            and c.name not in config.constants.REQUEST_COOKIES
        ]
        if not cookies:
            raise ValueError("No session")
        cookies.extend(dict(name=k, value=v, path="/", expires=None)
                       for k, v in config.constants.REQUEST_COOKIES.items())
        with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as file:
            json.dump({"userAgent": config.constants.BASE_HEADERS["User-Agent"], "cookies": cookies}, file)
        os.replace(file.name, directory / "session.json")
        print("Amazon.ca session ready.")
    finally:
        session.session.close()


if __name__ == "__main__":
    os.umask(0o077)
    logging.disable(logging.CRITICAL)
    for key in list(os.environ):
        if key.startswith("AMAZON_"):
            del os.environ[key]
    try:
        login(Path(sys.argv[1]).resolve())
    except Exception as error:
        sys.exit(f"Amazon sign-in failed ({type(error).__name__}). Run the login script again.")
