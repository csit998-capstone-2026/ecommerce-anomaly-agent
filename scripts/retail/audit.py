"""Independent CSV-to-table audit. This script does not read JS intermediate rows."""
from collections import defaultdict
from fractions import Fraction
from hashlib import sha256
import csv
import io
import json
from pathlib import Path
from statistics import median
import sys
from zipfile import ZipFile

ARCHIVE = "cc704ba15d6802f8262e6ec7d4c6041e4ad6366a94365e8c84f721e450eed774"
SHOPS = "CA_1 CA_2 CA_3 CA_4 TX_1 TX_2 TX_3 WI_1 WI_2 WI_3".split()
STATES = "steady fragile limited later relapse below".split()


def require(condition):
    if not condition:
        raise ValueError("Independent comparison failed")


def source(path, phase):
    # Read date columns by their literal names instead of offset arithmetic.
    slots = range(2) if phase == "development" else range(2, 8)
    by_cell = defaultdict(dict)
    with Path(path).open("rb") as f:
        require(sha256(f.read()).hexdigest() == ARCHIVE)
        with ZipFile(f) as z, z.open("sales_train_evaluation.csv") as csv_file:
            data = csv.reader(io.TextIOWrapper(csv_file, "utf-8"))
            head = next(data)
            positions = {k: [head.index("d_" + str(1494 + 56*k + d)) for d in range(56)] for k in slots}
            for r in data:
                shop, sku = SHOPS.index(r[head.index("store_id")]), r[head.index("item_id")]
                for k in slots:
                    batch = by_cell[k, shop]
                    require(sku not in batch)
                    batch[sku] = [int(r[i]) for i in positions[k]]
    require(len(by_cell) == 10*len(slots))
    require(all(len(table) == 3049 for table in by_cell.values()))
    return by_cell


def read_day(sku, r):
    require(len(r) == 56 and all(type(q) is int and q >= 0 for q in r))
    b = sum(r[:14])
    if not b:
        return "zero", None
    if Fraction(sum(r[14:28]), b) > Fraction(9, 10):
        return "ordinary", None
    group = "main" if b >= 14 and r[:14].count(0) <= 7 else "sparse"
    base = [r[d] + r[d+7] for d in range(7)]
    tested = [r[28:35], r[35:42]]
    limit = Fraction(9*b, 20)
    x, y = [sum(w) for w in tested]
    if x <= limit:
        state = "below" if y <= limit else "later"
    elif y <= limit:
        state = "relapse"
    else:
        unavailable = fragile = False
        for w in tested:
            for day in range(7):
                ref = sum(base[:day] + base[day+1:])
                remaining = sum(w[:day] + w[day+1:])
                if ref == 0:
                    unavailable = True
                elif Fraction(2 * remaining, ref) <= Fraction(9, 10):
                    fragile = True
        state = "fragile" if fragile else "limited" if unavailable else "steady"
    typical = median([20*q - 9*base[d] for week in tested for d, q in enumerate(week)]) > 0
    signal = dict(sku=sku, state=state, B=b, X=x, Y=y, median=typical)
    future = dict(both=min(sum(r[42:49]), sum(r[49:])) > limit, total=sum(r[42:]) > 2*limit)
    return group, dict(signal=signal, outcome=future)


def counts(rows):
    return dict(n=len(rows), both=sum(r["outcome"]["both"] for r in rows),
                total=sum(r["outcome"]["total"] for r in rows))


def weighted(r, config):
    s = r["signal"]
    w = config["weight"]
    return (s["X"]*(100-w) + s["Y"]*w)*2 > config["threshold"]*s["B"]


def verify_score(target, rows, config):
    def by_state(k):
        return [r for r in rows if r["signal"]["state"] == k]

    require(target["population"] == counts(rows))
    require(target["statuses"] == {s: counts(by_state(s)) for s in STATES})
    both = by_state("steady") + by_state("fragile") + by_state("limited")
    n = len(by_state("steady"))

    def top(key):
        def order(r):
            s = r["signal"]
            return -Fraction(key(s["X"], s["Y"]), s["B"]), s["sku"]
        return sorted(both, key=order)[:n]

    policies = {
        "none": [], "all": rows, "both": both, "steady": by_state("steady"),
        "latest": both + by_state("later"), "median": [r for r in rows if r["signal"]["median"]],
        "total": [r for r in rows if (r["signal"]["X"] + r["signal"]["Y"])*10 > 9*r["signal"]["B"]],
        "weighted": [r for r in rows if weighted(r, config)], "weakest": top(min),
        "pooled": top(lambda x,y: x+y),
    }
    require(target["methods"] == {k: counts(selection) for k, selection in policies.items()})
    pairs = defaultdict(lambda: [[], []])
    for row in both:
        s = row["signal"]
        pairs[s["B"],s["X"],s["Y"]][s["state"] != "steady"].append(row)
    matched = [(counts(a),counts(b)) for a,b in pairs.values() if a and b]
    w = target["pairs"]
    require(w["groups"] == len(matched))
    require(w["weight"] == sum(min(a["n"],b["n"]) for a,b in matched))
    require(w["steady"] == sum(a["n"] for a,_ in matched) and w["other"] == sum(b["n"] for _,b in matched))
    for label in ["both", "total"]:
        diff = sum((Fraction(a[label],a["n"]) - Fraction(b[label],b["n"]))*
                   min(a["n"],b["n"]) for a,b in matched)
        require(abs(float(diff) - w[label]) < 1e-8)


def audit(record, raw, parameter):
    primary, thin = [], []
    zero = ordinary = 0
    for sku in sorted(raw):
        group, row = read_day(sku, raw[sku])
        if group == "zero":
            zero += 1
        elif group == "ordinary":
            ordinary += 1
        else:
            (primary if group == "main" else thin).append(row)
    require(len(raw) == record["checked"] and (zero,ordinary) == (record["zero"],record["ordinary"]))
    content = [record["slot"],SHOPS[record["shop"]],primary,thin]
    require(sha256(json.dumps(content,separators=(",",":")).encode()).hexdigest() == record["digest"])
    verify_score(record["main"],primary,parameter)
    verify_score(record["sparse"],thin,parameter)
    sample = [v["signal"]["state"] for group in (primary,thin) for v in group[:5]]
    return primary, sample


def calibration(values, rows):
    grid = []
    positives = counts(rows)["both"]
    for w in range(0,101,25):
        for t in range(80,131,5):
            entry = dict(weight=w,threshold=t)
            selected = [r for r in rows if weighted(r,entry)]
            entry.update(positive=positives,selected=len(selected),correct=counts(selected)["both"])
            grid.append(entry)
    require(grid == values["grid"])

    def order(q):
        w,t = q["weight"],q["threshold"]
        return (-Fraction(2*q["correct"], q["positive"]+q["selected"] or 1), q["selected"]-q["correct"],
                abs(w-50), abs(t-90), w, t)
    winner = min(grid,key=order)
    require(values["parameter"] == {k:winner[k] for k in ("weight","threshold")})


def run():
    v = json.load(sys.stdin)
    if sys.argv[1] == "--trial":
        primary,_ = audit(v["block"],v["rows"],v["parameter"])
        calibration(v,primary)
    else:
        phase = v["phase"]
        data = source(sys.argv[1],phase)
        samples, main = [], []
        for record in v["blocks"]:
            batch, subset = audit(record,data.pop((record["slot"],record["shop"])),v["parameter"])
            if phase == "development":
                main.extend(batch)
            samples.extend(subset)
        require(not data)
        if phase == "development":
            calibration(v,main)
        require(v["http"]["confirmed"] == len(samples))
        for k in STATES:
            require(v["http"][k] == samples.count(k))
    print("verified")


if __name__ == "__main__":
    try:
        run()
    except Exception:
        sys.exit("Independent retail comparison failed")
