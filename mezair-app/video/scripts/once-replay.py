"""Reproduce the lost acknowledgement using separate merchant and gateway databases."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
import json
import sqlite3
import uuid

AMOUNT = 8400
TRIALS = 1000


def connect(path):
    db = sqlite3.connect(path, isolation_level=None, timeout=10)
    db.execute("PRAGMA journal_mode = WAL")
    db.execute("PRAGMA synchronous = NORMAL")
    return db


class Checkout:
    def __init__(self, folder):
        self.shop = connect(folder / "shop.db")
        self.gateway = connect(folder / "gateway.db")

    def close(self):
        self.shop.close()
        self.gateway.close()

    def pay(self, order, stable=False, crash=False, amount=AMOUNT, seller="north", barrier=None):
        # Persist the identifier before making the external call. Two workers can
        # race to create this row, but both use the winning identifier.
        key = uuid.uuid4().hex
        self.shop.execute(
            "INSERT OR IGNORE INTO payments VALUES (?,?,?,?,NULL)", (seller, order, key, amount)
        )
        saved, original, receipt = self.shop.execute(
            "SELECT id,amount,receipt FROM payments WHERE seller=? AND order_id=?", (seller, order)
        ).fetchone()
        if amount != original:
            raise ValueError("Amount changed")
        if receipt:
            return receipt
        if stable:
            key = saved
        if barrier:
            barrier.wait(timeout=10)
        # A separate atomic ledger models a gateway honoring idempotency keys.
        self.gateway.execute(
            "INSERT OR IGNORE INTO charges VALUES (?,?,?,?)", (seller, order, key, amount)
        )
        receipt = self.gateway.execute("SELECT rowid FROM charges WHERE id=?", (key,)).fetchone()[0]
        if crash:
            return None
        self.shop.execute("UPDATE payments SET receipt=? WHERE id=?", (receipt, saved))
        return receipt

    def count(self, order):
        return self.gateway.execute(
            "SELECT count(*) FROM charges WHERE order_id=?", (order,)
        ).fetchone()[0]


def replay(folder):
    app = Checkout(folder)
    app.shop.execute(
        "CREATE TABLE payments (seller,order_id,id UNIQUE,amount,receipt,PRIMARY KEY(seller,order_id))"
    )
    app.gateway.execute("CREATE TABLE charges (seller,order_id,id UNIQUE,amount)")
    app.pay("normal")
    app.pay("normal")
    assert app.count("normal") == 1
    app.pay("8042", crash=True)
    app.close()
    app = Checkout(folder)
    app.pay("8042")
    before = app.count("8042")
    assert before == 2
    for i in range(TRIALS):
        app.pay(str(i), stable=True, crash=True)
    app.close()
    # Two fresh workers retry after the gateway commit and before any receipt was saved.
    barrier = Barrier(2)

    def worker():
        client = Checkout(folder)
        try:
            return [client.pay(str(i), stable=True, barrier=barrier) for i in range(TRIALS)]
        finally:
            client.close()

    with ThreadPoolExecutor(2) as pool:
        left, right = [pool.submit(worker) for _ in range(2)]
        assert left.result() == right.result()
    app = Checkout(folder)
    duplicates = sum(app.count(str(i)) - 1 for i in range(TRIALS))
    assert duplicates == 0
    after = app.count("0")
    assert after == 1
    try:
        app.pay("0", stable=True, amount=AMOUNT + 1)
    except ValueError:
        pass
    else:
        raise AssertionError("Changed amount accepted")
    app.pay("0", seller="south", stable=True)
    assert app.count("0") == 2
    app.close()
    return dict(
        amount=AMOUNT,
        before=before,
        after=after,
        trials=TRIALS,
        retries=2 * TRIALS,
        duplicates=duplicates,
    )


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        result = replay(Path(directory))
    print(result)
    Path("src/once/replay.json").write_text(json.dumps(result, indent=2) + "\n")
