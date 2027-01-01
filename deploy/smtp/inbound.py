import asyncio
import base64
import collections
import hashlib
import http.client
import logging
import os
import re
import ssl
import time
from email import policy
from email.parser import BytesParser
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from pathlib import Path

import dkim
from aiosmtpd.smtp import SMTP
from cryptography.hazmat.primitives.serialization import load_pem_private_key

RECIPIENT = "verify@mail.osmiumremote.org"
HOST = "api.osmium.org.cn"
REPORT = "/api/email/inbound-report"
LIMIT = 262144
ADDRESS = re.compile(r"[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+", re.ASCII)
DIGITS = re.compile(r"[0-9]{6}", re.ASCII)


def digest(text):
    return hashlib.sha256(text.encode("ascii")).hexdigest()


class TextOnly(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("style", "head", "script"):
            self.skip += 1
        if tag in ("br", "p", "div", "li"):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in ("style", "head", "script") and self.skip:
            self.skip -= 1

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def mailbox(msg, field):
    headers = msg.get_all(field, [])
    if len(headers) != 1 or headers[0].defects or len(headers[0].addresses) != 1:
        return ""
    address = headers[0].addresses[0].addr_spec.lower()
    return address if len(address) <= 254 and ADDRESS.fullmatch(address) else ""


def content(msg):
    subject = str(msg.get("Subject", "")).strip()
    parts = list(msg.walk())
    if len(parts) > 16 or any(p.get_content_disposition() == "attachment" or p.get_content_maintype() == "message" for p in parts):
        return "format"
    bodies = []
    for part in parts:
        if part.get_content_type() not in ("text/plain", "text/html"):
            continue
        try:
            text = part.get_content()
            if part.get_content_type() == "text/html":
                html = TextOnly()
                html.feed(text)
                html.close()
                text = "".join(html.parts)
            text = text.strip()
        except (LookupError, UnicodeError, ValueError):
            return "format"
        if text:
            bodies.append(text)
    fields = ([subject] if subject else []) + bodies
    codes = {value for value in fields if DIGITS.fullmatch(value)}
    if len(codes) > 1 or any(len(re.findall(r"(?<![0-9])[0-9]{6}(?![0-9])", s)) > 1 for s in fields):
        return "multiple"
    if codes:
        code = next(iter(codes))
        if any(n != code for text in fields for n in re.findall(r"(?<![0-9])[0-9]{6}(?![0-9])", text)):
            return "multiple"
        return code
    if not fields:
        return "empty"
    return "length" if any(re.fullmatch(r"[0-9]+", s) for s in fields) else "format"


def inspect_message(raw, envelope, resolver=dkim.get_txt, now=None):
    if not raw or len(raw) > LIMIT or b"\x00" in raw or re.search(rb"(?<!\r)\n|\r(?!\n)", raw):
        return None
    msg = BytesParser(policy=policy.default).parsebytes(raw)
    sender = mailbox(msg, "From")
    if not sender or sender != envelope.lower() or mailbox(msg, "To") != RECIPIENT:
        return None
    if "Sender" in msg and mailbox(msg, "Sender") != sender:
        return None
    if msg.defects or msg.get("Auto-Submitted", "no").lower() != "no" or any(
            k in msg for k in ("Resent-From", "Resent-To", "List-Id", "In-Reply-To")):
        return None
    if any(len(msg.get_all(k, [])) > 1 for k in ("Subject", "Date", "Message-ID", "Content-Type", "Content-Transfer-Encoding")):
        return None
    now = int(time.time()) if now is None else now
    domain = sender.rsplit("@", 1)[1].encode("ascii")
    for index in range(min(3, len(msg.get_all("DKIM-Signature", [])))):
        verifier = dkim.DKIM(raw, minkey=1024, timeout=4)
        try:
            prep = verifier.verify_headerprep(index)
            if not prep:
                continue
            fields, signed, _ = prep
            if fields[b"d"].lower() != domain or fields[b"a"] not in (b"rsa-sha256", b"ed25519-sha256") or b"l" in fields:
                continue
            if not {b"from", b"to"}.issubset(signed) or ("Subject" in msg and b"subject" not in signed):
                continue
            if b"t" in fields:
                sent_at = int(fields[b"t"])
            elif b"date" in signed and "Date" in msg:
                sent_at = int(parsedate_to_datetime(str(msg["Date"])).timestamp())
            else:
                continue
            if not now - 600 <= sent_at <= now + 120:
                continue
            if not verifier.verify(idx=index, dnsfunc=resolver):
                continue
            tag = digest("osmium-mailbox-v1:" + sender)
            value = content(msg)
            finding = digest("osmium-digits-v1:" + tag + ":" + value) if DIGITS.fullmatch(value) else value
            receipt = hashlib.sha256(b"".join(fields[b"b"].split())).hexdigest()
            return sent_at, tag, finding, receipt
        except dkim.DnsTimeoutError:
            raise
        except (dkim.DKIMException, ValueError, KeyError, TypeError, OverflowError):
            continue
    return None


def post_receipt(key, context, event):
    message = ":".join(map(str, ("osmium-in-v1", int(time.time()), *event))).encode("ascii")
    signature = base64.urlsafe_b64encode(key.sign(message)).rstrip(b"=").decode("ascii")
    client = http.client.HTTPSConnection(HOST, timeout=5, context=context)
    try:
        client.request("POST", REPORT, message, {
            "Content-Type": "application/octet-stream",
            "X-Osmium-Mail-Signature": signature,
            "Cache-Control": "no-store",
        })
        return client.getresponse().status == 204
    finally:
        client.close()


class Inbox:
    def __init__(self, publish):
        self.publish = publish
        self.slots = asyncio.Semaphore(6)
        self.clients = collections.OrderedDict()

    async def handle_EHLO(self, server, session, envelope, hostname, responses):
        session.host_name = hostname
        return [line for line in responses if not line.upper().startswith("250-AUTH")]

    async def handle_RCPT(self, server, session, envelope, address, options):
        if address.lower() != RECIPIENT or envelope.rcpt_tos:
            return "550 5.1.1 Unknown recipient"
        if not session.ssl or not envelope.mail_from or not ADDRESS.fullmatch(envelope.mail_from.lower()):
            return "550 5.7.1 Invalid sender"
        now = time.monotonic()
        source = session.peer[0]
        start, count = self.clients.pop(source, (now, 0))
        if now - start >= 60:
            start, count = now, 0
        self.clients[source] = (start, count + 1)
        if len(self.clients) > 4096:
            self.clients.popitem(last=False)
        if count >= 90 or self.slots.locked():
            return "451 4.7.1 Try later"
        envelope.rcpt_tos.append(RECIPIENT)
        return "250 2.1.5 OK"

    async def handle_DATA(self, server, session, envelope):
        if not session.ssl or envelope.rcpt_tos != [RECIPIENT] or self.slots.locked():
            return "451 4.7.1 Try later"
        async with self.slots:
            try:
                event = await asyncio.to_thread(inspect_message, envelope.original_content, envelope.mail_from)
                if not event:
                    return "550 5.7.1 A current domain-signed message is required"
                for retry in range(2):
                    try:
                        if await asyncio.to_thread(self.publish, event):
                            return "250 2.0.0 OK"
                    except (OSError, http.client.HTTPException):
                        pass
                    if not retry:
                        await asyncio.sleep(1)
                return "451 4.3.0 Verification service unavailable"
            except Exception:
                return "451 4.3.0 Unable to process verification"

    async def handle_exception(self, error):
        return "451 4.3.0 Invalid transaction"


async def main():
    directory = Path(os.environ["CREDENTIALS_DIRECTORY"])
    private = load_pem_private_key((directory / "inbound.pem").read_bytes(), password=None)
    outgoing = ssl.create_default_context()
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    tls.load_cert_chain(directory / "chain.pem", directory / "tls.key")
    handler = Inbox(lambda event: post_receipt(private, outgoing, event))
    loop = asyncio.get_running_loop()
    service = await loop.create_server(
        lambda: SMTP(handler, hostname="mail.osmiumremote.org", ident="ESMTP", data_size_limit=LIMIT,
                     tls_context=tls, require_starttls=True, timeout=40, enable_SMTPUTF8=False,
                     auth_exclude_mechanism=["PLAIN", "LOGIN"], command_call_limit={"RCPT": 6, "DATA": 2, "*": 10}),
        "0.0.0.0", 25, backlog=64)
    print("Inbound verification ready", flush=True)
    async with service:
        await service.serve_forever()


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    asyncio.run(main())
