"""Read two named files without extracting anything to disk. No dataset download."""
import csv
import hashlib
import io
import json
import sys
from datetime import date, timedelta
from pathlib import Path
from zipfile import ZipFile

LOCK = "cc704ba15d6802f8262e6ec7d4c6041e4ad6366a94365e8c84f721e450eed774"


def check(valid):
    if not valid:
        raise ValueError("Not the pinned daily retail archive")


def members(archive, phase):
    check(phase in ("development", "confirmation"))
    with Path(archive).open("rb") as source:
        sha = hashlib.sha256()
        for piece in iter(lambda: source.read(1024 * 1024), b""):
            sha.update(piece)
        check(sha.hexdigest() == LOCK)
        with ZipFile(source) as z:
            with z.open("calendar.csv") as f:
                dates = [v["date"] for v in csv.DictReader(io.TextIOWrapper(f, "utf-8"))]
                check(len(dates) == 1969)
                check(all(date(2011, 1, 29) + timedelta(days=i) == date.fromisoformat(d)
                          for i, d in enumerate(dates)))
            first, last = (1494, 1605) if phase == "development" else (1606, 1941)
            with z.open("sales_train_evaluation.csv") as f:
                reader = csv.reader(io.TextIOWrapper(f, "utf-8"))
                head = next(reader)
                check(head == ["item_id", "dept_id", "cat_id", "store_id", "state_id"]
                      + [f"d_{i}" for i in range(1, 1942)])
                for row in reader:
                    check(len(row) == len(head))
                    region = row[4 + first:5 + last]
                    check(all(q.isascii() and q.isdecimal() for q in region))
                    yield [row[3], row[0], [int(q) for q in region]]


if __name__ == "__main__":
    try:
        check(len(sys.argv) == 3)
        for series in members(sys.argv[1], sys.argv[2]):
            print(json.dumps(series, separators=(",", ":")))
    except BrokenPipeError:
        sys.exit(1)
    except (OSError, ValueError, KeyError):
        sys.exit("Unable to verify the retail archive")
