#!/usr/bin/env python3
"""Canonical YOURWAY payment-request PDF renderer. No live data, network, or sending.

Usage: python3 render_payment_request.py --input private.json --output request.pdf
Requires reportlab, DejaVu Sans fonts, and FriBidi or python-bidi.
The JSON input and PDF output are private. Never commit them.
"""
import argparse
import ctypes
import ctypes.util
import json
import os
import re
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

INK, GRAY, PINK, LINE = "#242327", "#646168", "#db2375", "#e5e2e5"
W, H = A4
L, R = 59, W - 59


def clean_text(value, name, required=True):
    if value is None and not required:
        return ""
    if not isinstance(value, str) or (required and not value.strip()):
        raise ValueError(f"Missing/invalid field: {name}")
    return value.strip()


def amount(value, name, positive=False):
    try:
        number = Decimal(str(value))
        if not number.is_finite() or number < 0 or (positive and number <= 0):
            raise ValueError(f"Invalid amount: {name}")
        return number
    except (InvalidOperation, TypeError):
        raise ValueError(f"Invalid amount: {name}") from None


def validate(payload):
    if not isinstance(payload, dict):
        raise ValueError("Input must be an object")
    issuer = clean_text(payload.get("seller_id"), "seller_id")
    if not re.fullmatch(r"[0-9]{9}", issuer):
        raise ValueError("seller_id must contain exactly nine digits, including leading zeroes")
    try:
        issue_date = date.fromisoformat(clean_text(payload.get("date"), "date"))
    except ValueError:
        raise ValueError("date must be YYYY-MM-DD") from None
    data = {"seller_id": issuer, "date": issue_date.strftime("%d.%m.%Y")}
    for key in ("bill_to", "service_recipient"):
        data[key] = clean_text(payload.get(key), key)
    for key in ("bill_to_id", "contact", "due_date"):
        data[key] = clean_text(payload.get(key), key, required=False)
    if not isinstance(payload.get("items"), list) or not payload["items"]:
        raise ValueError("At least one item is required")
    data["items"] = []
    total = Decimal(0)
    for i, item in enumerate(payload["items"]):
        name = clean_text(item.get("name"), f"items[{i}].name")
        qty = amount(item.get("quantity"), f"items[{i}].quantity", positive=True)
        price = amount(item.get("unit_price"), f"items[{i}].unit_price")
        if price != price.quantize(Decimal("0.01")):
            raise ValueError("Unit price must have at most two decimal places")
        subtotal = qty * price
        if subtotal != subtotal.quantize(Decimal("0.01")):
            raise ValueError("Subtotal must have at most two decimal places")
        details = item.get("details", [])
        if not isinstance(details, list):
            raise ValueError("details must be a list of strings")
        details = [clean_text(x, "details") for x in details]
        unit = clean_text(item.get("unit"), "unit", required=False)
        data["items"].append(dict(name=name, quantity=qty, unit_price=price, subtotal=subtotal, details=details, unit=unit))
        total += subtotal
    agreed = amount(payload.get("expected_total"), "expected_total", positive=True)
    if total != agreed:
        raise ValueError("Calculated total differs from the agreed total")
    data["total"] = total
    payment = payload.get("payment")
    if not isinstance(payment, dict):
        raise ValueError("An approved payment method is required")
    phone = clean_text(payment.get("phone"), "payment.phone", required=False)
    if phone and not re.fullmatch(r"[+0-9() -]{7,20}", phone):
        raise ValueError("Invalid payment phone")
    bank = [clean_text(payment.get(k), f"payment.{k}", required=False) for k in ("bank", "branch", "account", "owner")]
    if any(bank) and not all(bank):
        raise ValueError("All four bank fields must be supplied together")
    if not (phone or all(bank)):
        raise ValueError("An approved payment method is required")
    data["phone"] = phone
    data["bank"] = bank if all(bank) else None
    return data


def init_bidi():
    try:
        lib = ctypes.CDLL(ctypes.util.find_library("fribidi") or "libfribidi.so.0")
        lib.fribidi_get_bidi_type.argtypes = [ctypes.c_uint32]
        lib.fribidi_get_bidi_type.restype = ctypes.c_uint32
        lib.fribidi_log2vis.argtypes = [ctypes.POINTER(ctypes.c_uint32), ctypes.c_int, ctypes.POINTER(ctypes.c_uint32),
                                       ctypes.POINTER(ctypes.c_uint32), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
        lib.fribidi_log2vis.restype = ctypes.c_uint8
        def rtl(text):
            if not text:
                return ""
            source = (ctypes.c_uint32 * len(text))(*map(ord, text))
            target = (ctypes.c_uint32 * len(text))()
            base = ctypes.c_uint32(lib.fribidi_get_bidi_type(ord("א")))
            lib.fribidi_log2vis(source, len(text), ctypes.byref(base), target, None, None, None)
            return "".join(chr(x) for x in target)
        return rtl
    except OSError:
        try:
            from bidi.algorithm import get_display
        except ImportError:
            raise RuntimeError("Install FriBidi or python-bidi; do not improvise a different template") from None
        return lambda text: get_display(text, base_dir="R")


def fonts(font_dir=None):
    candidates = [Path(font_dir)] if font_dir else [
        Path(os.environ.get("YOURWAY_FONT_DIR", "/usr/share/fonts/truetype/dejavu")),
        Path("/usr/local/share/fonts"), Path("/opt/homebrew/share/fonts"),
    ]
    root = next((p for p in candidates if (p/"DejaVuSans.ttf").is_file()
                 and (p/"DejaVuSans-Bold.ttf").is_file()), None)
    if root is None:
        raise RuntimeError("DejaVu Sans regular and bold are required; set --font-dir")
    pdfmetrics.registerFont(TTFont("D", str(root/"DejaVuSans.ttf")))
    pdfmetrics.registerFont(TTFont("DB", str(root/"DejaVuSans-Bold.ttf")))


def number(n):
    return format(n, ",.2f").rstrip("0").rstrip(".") if n != n.to_integral_value() else format(n, ",.0f")


def money(n):
    return "₪" + number(n)


def render(payload, output, font_dir=None):
    d = validate(payload)
    rtl = init_bidi()
    fonts(font_dir)
    out = Path(output)
    out.parent.mkdir(parents=True, exist_ok=True)
    c = canvas.Canvas(str(out), pagesize=A4)
    c.setTitle("YOURWAY AI | דרישת תשלום " + d["date"])
    c.setAuthor("שיר אורן | YOURWAY AI")
    def font(size=11, bold=False, col=INK):
        c.setFont("DB" if bold else "D", size)
        c.setFillColor(HexColor(col))
    def right(s, x, y, size=11, bold=False, col=INK):
        font(size, bold, col); c.drawRightString(x, y, rtl(s))
    def left(s, x, y, size=11, bold=False, col=INK):
        font(size, bold, col); c.drawString(x, y, s)
    def rule(y, width=1, color=LINE):
        c.setStrokeColor(HexColor(color)); c.setLineWidth(width); c.line(L, y, R, y)
    def measure(s, size, bold):
        return pdfmetrics.stringWidth(rtl(s), "DB" if bold else "D", size)
    def wrap(s, max_width, size=11, bold=False):
        result = []
        for para in s.splitlines():
            line = ""
            for word in para.split():
                if measure((line+" "+word).strip(), size, bold) <= max_width:
                    line = (line+" "+word).strip()
                else:
                    if line:
                        result.append(line)
                    line = ""
                    for ch in word:
                        if line and measure(line+ch, size, bold) > max_width:
                            result.append(line); line = ""
                        line += ch
            result.append(line)
        return result or [""]
    def end_page():
        for n, col in enumerate(("#df2372", "#f2db68", "#72d1b0")):
            c.setFillColor(HexColor(col)); c.rect(n*W/3, 0, W/3+0.2, 4, stroke=0, fill=1)
        c.showPage()
    def head(first):
        font(19, True); c.drawRightString(R-25, H-72, "YOURWAY")
        font(19, True, PINK); c.drawRightString(R, H-72, "AI")
        right("שיר אורן · עוסק פטור", R, H-93, 11, True)
        right("מספר עוסק פטור: "+d["seller_id"], R, H-108, 10, True)
        right("shiroren.ai  ·  shiroren.ai/school", R, H-124, 10, False, GRAY)
        left(d["date"], L, H-72, 11, False, GRAY)
        rule(H-139, 1.6, INK)
        right("דרישת תשלום" if first else "דרישת תשלום (המשך)", R, H-181, 25, True)
        if not first:
            return H-205
        midpoint = (L+R)/2
        def field(label, value, x, y):
            if not value:
                return y
            right(label, x, y, 10, False, GRAY)
            for n, line in enumerate(wrap(value, (R-L)/2-22, 13, True)):
                right(line, x, y-20-n*17, 13, True)
            return y-28-17*len(wrap(value, (R-L)/2-22, 13, True))
        y = H-214
        next_y = min(field("לכבוד", d["bill_to"], R, y), field("ח״פ / ת״ז", d["bill_to_id"], midpoint-14, y))
        y = min(field("מקבל השירות", d["service_recipient"], R, next_y-10),
                field("איש קשר", d["contact"], midpoint-14, next_y-10))
        if d["due_date"]:
            right("מועד לתשלום: "+d["due_date"], R, y-6, 10, False, GRAY); y -= 22
        return y-12
    hours = all(item["unit"] == "שעות" for item in d["items"])
    def table_header(top):
        c.setFillColor(HexColor("#faf8f9")); c.rect(L, top-28, R-L, 28, stroke=0, fill=1)
        rule(top); rule(top-28)
        right("שירות", R-8, top-18, 10, True, GRAY)
        right("שעות" if hours else "כמות", L+171, top-18, 10, True, GRAY)
        right("מחיר לשעה" if hours else "מחיר יחידה", L+108, top-18, 10, True, GRAY)
        right("סכום", L+45, top-18, 10, True, GRAY)
        return top-48
    y = table_header(head(True))
    def next_table_page():
        end_page()
        return table_header(head(False))
    for item in d["items"]:
        name_lines = wrap(item["name"], R-(L+179)-13, 11, True)
        if y - 18*(min(len(name_lines), 4)+1) < 85:
            y = next_table_page()
        qty = number(item["quantity"])
        if item["unit"] and not hours:
            qty += " " + item["unit"]
        right(qty, L+171, y, 10)
        right(money(item["unit_price"]), L+108, y, 11)
        right(money(item["subtotal"]), L+45, y, 11, True)
        for line in name_lines:
            if y < 85:
                y = next_table_page()
            right(line, R-8, y, 11, True); y -= 18
        if item["details"]:
            y -= 4
        for detail in item["details"]:
            for line in wrap("• "+detail, R-L-16, 10.6):
                if y < 85:
                    y = next_table_page()
                right(line, R-8, y, 10.6); y -= 19
        rule(y-3); y -= 23
    # Keep total and payment details together. The whole block is part of the canonical PDF.
    required = 148 + (35 if d["phone"] else 0) + (78 if d["bank"] else 0)
    if y-required < 45:
        end_page(); y=head(False)-8
    right("סה״כ לתשלום", R-8, y-7, 13, True); left(money(d["total"]), L+8, y-7, 23, True)
    rule(y-20, 1.6, INK); y -= 51
    right("אפשרויות לביצוע התשלום", R, y, 13, True); y -= 13; rule(y); y -= 20
    if d["phone"]:
        right("Bit / PayBox", R, y, 11, True); left(d["phone"], L, y, 11); y -= 13; rule(y); y -= 22
    if d["bank"]:
        bank, branch, account, owner = d["bank"]
        right("העברה בנקאית", R, y, 11, True); y -= 20
        for line in wrap("בנק "+bank+" · סניף "+branch, R-L, 11):
            right(line, R, y, 11); y -= 18
        for line in wrap("חשבון "+account+" · מוטב: "+owner, R-L, 11):
            right(line, R, y, 11); y -= 18
    y -= 18
    right("דרישת תשלום בלבד. מסמך זה אינו קבלה ואינו חשבונית.", R, y, 9, False, GRAY)
    right("קבלה רשמית תופק לאחר קבלת התשלום.", R, y-16, 9, False, GRAY)
    end_page(); c.save()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--font-dir")
    args = parser.parse_args()
    with open(args.input, encoding="utf-8") as source:
        payload = json.load(source)
    try:
        render(payload, args.output, args.font_dir)
    except (ValueError, RuntimeError) as exc:
        parser.exit(2, f"Payment request not generated: {exc}\n")


if __name__ == "__main__":
    main()
