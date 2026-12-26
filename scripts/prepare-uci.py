"""Build a daily, SKU-only extract of the official UCI Online Retail workbook."""

import argparse
import csv
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from hashlib import sha256
from io import BytesIO, StringIO
import json
import math
from pathlib import Path
import platform
import re
from tempfile import NamedTemporaryFile
from xml.etree import ElementTree as ET
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "data" / "uci-replay"
SOURCE_XLSX_SHA256 = "43465a06f2ccf7c8b5bd2892bc7defb52f97487934fe93b16ae4c3936424676d"
BASE = date(2011, 9, 5)
COMPARE = date(2011, 10, 3)
END = date(2011, 10, 30)
MIN_DAYS = 14
MAX_SKUS = 60
EXCEL_EPOCH = date(1899, 12, 30)  # Excel 1900 system, for dates after 1900-02-28.
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
SKU = re.compile(r"[0-9]{5}[a-zA-Z]{0,2}")
HEADERS = {"A": "InvoiceNo", "B": "StockCode", "D": "Quantity", "E": "InvoiceDate", "F": "UnitPrice"}


def document_status(text):
    """Reduce the document field immediately. Never keep its identifier."""
    if text[:1].lower() == "c":
        return "cancelled"
    return "sale" if re.fullmatch(r"[0-9]{6}", text) else "invalidDocument"


def shared_strings(book):
    with book.open("xl/sharedStrings.xml") as stream:
        index = 0
        for _, elem in ET.iterparse(stream):
            if elem.tag == NS + "si":
                yield index, "".join(s.text or "" for s in elem.iter(NS + "t")).strip()
                index += 1
                elem.clear()


def read_rows(book):
    """Access only A, B, D, E and F. Discard each XML row after processing."""
    headers, flags = {}, {}
    for index, text in shared_strings(book):
        if text in HEADERS.values():
            headers[str(index)] = text
        flags[str(index)] = document_status(text)
    parent = None
    with book.open("xl/worksheets/sheet1.xml") as stream:
        for event, elem in ET.iterparse(stream, events=("start", "end")):
            if event == "start" and elem.tag == NS + "sheetData":
                parent = elem
            if event != "end" or elem.tag != NS + "row":
                continue
            fields = {}
            header = elem.get("r") == "1"
            for cell in elem:
                column = cell.get("r", "").rstrip("0123456789")
                if column not in HEADERS:
                    continue
                value = (cell.findtext(NS + "v") or "").strip()
                shared = cell.get("t") == "s"
                if header:
                    fields[column] = headers.get(value) if shared else value
                elif column == "A":
                    fields[column] = flags.get(value, "invalidDocument") if shared else document_status(value)
                elif column == "B":
                    # Resolve only the shared-string indexes actually used as SKUs.
                    fields[column] = (shared, value)
                else:
                    fields[column] = value if not shared else ""
            elem.clear()
            if parent is not None:
                parent.clear()
            if header:
                if fields != HEADERS:
                    raise ValueError("Unexpected UCI worksheet header")
            else:
                yield fields


def number(value):
    try:
        return float(value)
    except (ValueError, TypeError):
        return math.nan


def aggregate(archive_bytes, *, require_official=False):
    with ZipFile(BytesIO(archive_bytes)) as outer:
        member = outer.getinfo("Online Retail.xlsx")
        if member.file_size > 32 * 1024 * 1024:
            raise ValueError("Unexpected workbook size")
        binary = outer.read(member)
    workbook_hash = sha256(binary).hexdigest()
    if require_official and workbook_hash != SOURCE_XLSX_SHA256:
        raise ValueError("Workbook digest differs from the reviewed UCI release")
    discarded = dict.fromkeys(("invalidDate", "outsideWindows", "cancelled", "invalidDocument",
                               "invalidSku", "invalidPrice", "invalidUnits"), 0)
    rows_read = 0
    # Quantities and counts only, keyed by a StockCode cell and calendar day.
    units = defaultdict(int)
    lines = defaultdict(int)
    with ZipFile(BytesIO(binary)) as book:
        properties = ET.fromstring(book.read("xl/workbook.xml")).find(NS + "workbookPr")
        if properties is not None and properties.get("date1904") in ("1", "true"):
            raise ValueError("Expected the Excel 1900 date system")
        for row in read_rows(book):
            rows_read += 1
            serial = number(row.get("E"))
            if not math.isfinite(serial) or not 61 <= serial <= 2958465:
                discarded["invalidDate"] += 1
                continue
            day = EXCEL_EPOCH + timedelta(days=int(serial))
            if not BASE <= day <= END:
                discarded["outsideWindows"] += 1
                continue
            status = row.get("A", "invalidDocument")
            if status != "sale":
                discarded[status] += 1
                continue
            quantity = number(row.get("D"))
            if not math.isfinite(quantity) or not quantity.is_integer() or quantity <= 0:
                discarded["invalidUnits"] += 1
                continue
            price = number(row.get("F"))
            if not math.isfinite(price) or price <= 0:
                discarded["invalidPrice"] += 1
                continue
            code = row.get("B", (False, ""))
            units[code, day] += int(quantity)
            lines[code, day] += 1

        requested = {key for (shared, key), _ in units if shared}
        codes = {str(i): v for i, v in shared_strings(book) if str(i) in requested and SKU.fullmatch(v)}

    daily = defaultdict(lambda: defaultdict(int))
    for ((shared, code), day), value in units.items():
        sku = codes.get(code, "") if shared else code
        if not SKU.fullmatch(sku):
            discarded["invalidSku"] += lines[(shared, code), day]
        else:
            daily[sku][day] += value

    eligible = []
    for sku, observations in daily.items():
        baseline = [v for d, v in observations.items() if d < COMPARE]
        if len(baseline) >= MIN_DAYS:
            eligible.append((-len(baseline), -sum(baseline), sku))
    selected = [sku for _, _, sku in sorted(eligible)[:MAX_SKUS]]
    if not selected:
        raise ValueError("No SKU has sufficient baseline coverage")
    out = StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(("skuId", "observedDate", "units_sold"))
    for sku in selected:
        for day, value in sorted(daily[sku].items()):
            writer.writerow((sku, day.isoformat(), value))
    return out.getvalue().encode("ascii"), {
        "workbookSha256": workbook_hash,
        "rowsRead": rows_read,
        "excludedRows": discarded,
        "qualifyingRows": rows_read - sum(discarded.values()),
        "skusInEitherWindow": len(daily),
        "eligibleSkus": len(eligible),
        "selectedSkus": selected,
        "observedSkuDays": sum(len(daily[sku]) for sku in selected),
    }


def replace_file(path, payload):
    with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(payload)
    Path(temp.name).replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Official UCI ZIP kept outside the repository")
    args = parser.parse_args()
    if ROOT in args.archive.resolve().parents:
        parser.error("Keep the original archive outside the repository")
    archive = args.archive.read_bytes()
    payload, stats = aggregate(archive, require_official=True)
    manifest = {
        "version": "uci-online-retail-daily-v1",
        "source": {
            "citation": "Chen, D. (2015). Online Retail [Dataset]. UCI Machine Learning Repository.",
            "doi": "https://doi.org/10.24432/C5BW33",
            "page": "https://archive.ics.uci.edu/dataset/352/online+retail",
            "license": "CC BY 4.0",
            "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
            "archiveSha256": sha256(archive).hexdigest(),
        },
        "aggregatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "timeMeaning": "Local aggregate generation and capture, not the original retailer's update time.",
        "derivation": "Positive units on eligible non-cancelled, positive-price rows summed by StockCode and workbook calendar date. Missing dates stay unknown.",
        "selection": "Baseline observed days descending, baseline units descending, StockCode ascending.",
        "baselineWindow": {"start": BASE.isoformat(), "end": (COMPARE - timedelta(days=1)).isoformat()},
        "anomalyWindow": {"start": COMPARE.isoformat(), "end": END.isoformat()},
        "minDays": MIN_DAYS,
        "limit": MAX_SKUS,
        "stats": stats,
        "dailySha256": sha256(payload).hexdigest(),
        "scriptSha256": sha256(Path(__file__).read_bytes()).hexdigest(),
        "python": platform.python_version(),
    }
    OUTPUT.mkdir(parents=True, exist_ok=True)
    replace_file(OUTPUT / "daily.csv", payload)
    replace_file(OUTPUT / "manifest.json", (json.dumps(manifest, indent=2) + "\n").encode())
    print(f"Selected {len(stats['selectedSkus'])} SKUs and {stats['observedSkuDays']} observed SKU-days.")


if __name__ == "__main__":
    main()
