"""Every writer of `order_items`, listed (VS-023 Checkpoint 4). The lines lock in
`SqlOrderStore.lock_lines` is redundant only while each writer of an existing line holds
the order's lock first; a new writer fails here and forces that re-check (ADR-024 d9)."""

import ast
import re
from pathlib import Path

SRC = Path(__file__).resolve().parents[3] / "src" / "app"
RAW_SQL = re.compile(r"\b(?:UPDATE|DELETE\s+FROM|INSERT\s+INTO)\s+order_items\b", re.IGNORECASE)

# (module, function) -> why the lines lock is not needed for it.
KNOWN_WRITERS = {
    ("ordering/infrastructure/orders.py", "insert_lines"): "new rows, invisible until commit",
    ("ordering/infrastructure/orders.py", "set_line_status"): "only under the orders lock",
    ("ordering/infrastructure/orders.py", "set_line_delivered"): "only under the orders lock",
    ("ordering/infrastructure/orders.py", "move_line"): "only under the orders lock",  # VS-029
    ("ordering/infrastructure/orders.py", "cancel_order_lines"): "only under the orders lock",
    # VS-029b: timestamps only, never a state.
    ("ordering/infrastructure/orders.py", "stamp_receipt_confirmed"): "only under the orders lock",
    ("ordering/infrastructure/orders.py", "stamp_problem_reported"): "only under the orders lock",
    # NV-01: a void's `refunded` lines back to their prior state.
    ("ordering/infrastructure/orders.py", "restore_refunded_lines"): "only under the orders lock",
    ("ordering/infrastructure/orders.py", "mark_lines_refunded"): "only under the orders lock",
}
# Callers of `set_line_status`: each must hold `lock_order_for_change`'s locks.
KNOWN_LINE_STATUS_CALLERS = {
    ("ordering/public.py", "mark_order_paid"),
    ("ordering/public.py", "release_unpaid_order"),  # VS-024 plan 6.1
    ("ordering/public.py", "cancel_lines_for_chargeback"),  # VS-030 D4: same
}


def _aliases(tree: ast.Module) -> set[str]:
    """Names bound to OrderItemModel: the class itself and `_I = OrderItemModel` style."""
    names = {"OrderItemModel"}
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            pairs: list[tuple[ast.expr, ast.expr]] = []
            for target in node.targets:
                if isinstance(target, ast.Tuple) and isinstance(node.value, ast.Tuple):
                    pairs += list(zip(target.elts, node.value.elts, strict=False))
                else:
                    pairs.append((target, node.value))
            for target, value in pairs:
                if (
                    isinstance(target, ast.Name)
                    and isinstance(value, ast.Name)
                    and value.id in names
                ):
                    names.add(target.id)
    return names


def _functions(tree: ast.Module) -> list[ast.FunctionDef | ast.AsyncFunctionDef]:
    return [n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef | ast.AsyncFunctionDef)]


def _writers() -> set[tuple[str, str]]:
    found: set[tuple[str, str]] = set()
    for path in SRC.rglob("*.py"):
        module = path.relative_to(SRC).as_posix()
        source = path.read_text(encoding="utf-8")
        tree = ast.parse(source)
        aliases = _aliases(tree)
        for function in _functions(tree):
            for node in ast.walk(function):
                orm_write = (
                    isinstance(node, ast.Call)
                    and isinstance(node.func, ast.Name)
                    and node.func.id in {"insert", "update", "delete"}
                    and node.args
                    and isinstance(node.args[0], ast.Name)
                    and node.args[0].id in aliases
                )
                raw_write = (
                    isinstance(node, ast.Constant)
                    and isinstance(node.value, str)
                    and RAW_SQL.search(node.value) is not None
                )
                if orm_write or raw_write:
                    found.add((module, function.name))
    return found


def _callers(name: str) -> set[tuple[str, str]]:
    found: set[tuple[str, str]] = set()
    for path in SRC.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for function in _functions(tree):
            for node in ast.walk(function):
                if (
                    isinstance(node, ast.Call)
                    and isinstance(node.func, ast.Attribute)
                    and node.func.attr == name
                ):
                    found.add((path.relative_to(SRC).as_posix(), function.name))
    return found


def test_every_order_items_writer_is_known() -> None:
    assert _writers() == set(KNOWN_WRITERS), (
        "A new writer of order_items: check it takes the orders lock first (ADR-024 d9), "
        "then list it here."
    )


def test_line_statuses_change_only_under_the_orders_lock() -> None:
    assert _callers("set_line_status") == KNOWN_LINE_STATUS_CALLERS
    # VS-031's cancel writer, called with the caller's LockedOrder.
    assert _callers("cancel_order_lines") == {("ordering/public.py", "cancel_lines")}
    # VS-030 and NV-01: `-> refunded` and back, each with the caller's LockedOrder.
    assert _callers("mark_lines_refunded") == {("ordering/public.py", "refund_lines")}
    assert _callers("restore_refunded_lines") == {("ordering/public.py", "reopen_refunded_lines")}
    source = (SRC / "ordering" / "public.py").read_text(encoding="utf-8")
    mark = next(f for f in _functions(ast.parse(source)) if f.name == "mark_order_paid")
    assert any(arg.arg == "locked" for arg in mark.args.args), "takes a LockedOrder"


def test_a_delivery_is_written_only_under_the_orders_lock() -> None:
    assert _callers("set_line_delivered") == {("ordering/public.py", "mark_stl_line_delivered")}
    source = (SRC / "ordering" / "public.py").read_text(encoding="utf-8")
    mark = next(f for f in _functions(ast.parse(source)) if f.name == "mark_stl_line_delivered")
    assert any(arg.arg == "locked" for arg in mark.args.args), "takes a LockedOrder"


def test_physical_edges_are_written_only_under_the_orders_lock() -> None:
    assert _callers("move_line") == {
        ("ordering/public.py", "transition_physical_line"),
        ("ordering/public.py", "hand_over_cash_lines"),
    }
    source = (SRC / "ordering" / "public.py").read_text(encoding="utf-8")
    for name in ("transition_physical_line", "hand_over_cash_lines"):
        writer = next(f for f in _functions(ast.parse(source)) if f.name == name)
        assert any(arg.arg == "locked" for arg in writer.args.args), f"{name} takes a LockedOrder"


def test_only_the_delivery_writer_sets_fulfilled_at_or_delivered_by() -> None:
    pattern = re.compile(r"\.values\([^)]*(fulfilled_at|delivered_by)")
    hits = {
        path.relative_to(SRC).as_posix()
        for path in SRC.rglob("*.py")
        if pattern.search(path.read_text("utf-8"))
    }
    assert hits == {"ordering/infrastructure/orders.py"}


def _call_lines(function: ast.AST) -> dict[str, int]:
    """Called name -> first source line, since `ast.walk` is breadth-first."""
    lines: dict[str, int] = {}
    for node in ast.walk(function):
        if isinstance(node, ast.Call):
            func = node.func
            name = func.id if isinstance(func, ast.Name) else getattr(func, "attr", "")
            lines[name] = min(lines.get(name, node.lineno), node.lineno)
    return lines


def test_receipt_timestamps_are_written_only_after_the_owned_order_lock() -> None:
    receipt = "ordering/application/services/receipt.py"
    writers = {
        "confirm_receipt": "stamp_receipt_confirmed",
        "report_problem": "stamp_problem_reported",
    }
    tree = ast.parse((SRC / receipt).read_text(encoding="utf-8"))
    for caller, stamp in writers.items():
        assert _callers(stamp) == {(receipt, caller)}
        calls = _call_lines(next(f for f in _functions(tree) if f.name == caller))
        assert calls["_received"] < calls[stamp], caller
    locks = _call_lines(next(f for f in _functions(tree) if f.name == "_received"))
    assert locks["lock_owned_order"] < locks["lock_lines"]


# VS-036 plan 3.2a, layer 1: the store methods that write `fulfillment_status`.
STATE_WRITERS = {
    ("ordering/infrastructure/orders.py", "set_line_status"),
    ("ordering/infrastructure/orders.py", "set_line_delivered"),
    ("ordering/infrastructure/orders.py", "move_line"),
    ("ordering/infrastructure/orders.py", "cancel_order_lines"),
    ("ordering/infrastructure/orders.py", "restore_refunded_lines"),  # NV-01
    ("ordering/infrastructure/orders.py", "mark_lines_refunded"),  # NV-01
}
# The one exemption: new rows are `pending`, which never earns the badge.
STATE_WRITER_EXEMPT = {("ordering/infrastructure/orders.py", "insert_lines")}
# Layer 2: W1-W8, every caller of a state writer; each must call the badge hook after it.
BADGE_HOOKED_CALLERS = {
    ("ordering/public.py", "mark_order_paid"),  # W1
    ("ordering/public.py", "cancel_lines"),  # W2
    ("ordering/public.py", "mark_stl_line_delivered"),  # W3
    ("ordering/public.py", "transition_physical_line"),  # W4
    ("ordering/public.py", "hand_over_cash_lines"),  # W5
    ("ordering/public.py", "refund_lines"),  # W6
    ("ordering/public.py", "cancel_lines_for_chargeback"),  # W7
    ("ordering/public.py", "release_unpaid_order"),  # W8
    ("ordering/public.py", "reopen_refunded_lines"),  # W9, NV-01
}
BADGE_HOOK = "_refresh_review_badges"


def _writes_status(function: ast.AST) -> bool:
    for node in ast.walk(function):
        if isinstance(node, ast.keyword) and node.arg == "fulfillment_status":
            return True
        if isinstance(node, ast.Dict) and any(
            isinstance(key, ast.Constant) and key.value == "fulfillment_status" for key in node.keys
        ):
            return True
    return False


def _status_writers() -> set[tuple[str, str]]:
    found: set[tuple[str, str]] = set()
    for module, name in _writers():
        tree = ast.parse((SRC / module).read_text(encoding="utf-8"))
        if any(f.name == name and _writes_status(f) for f in _functions(tree)):
            found.add((module, name))
    return found


def test_every_writer_of_a_line_state_is_listed_for_the_badge() -> None:
    assert _status_writers() == STATE_WRITERS | STATE_WRITER_EXEMPT, (
        "A new writer of order_items.fulfillment_status: list it in STATE_WRITERS and hook "
        "its callers (VS-036 plan 3.2a), or exempt it with the reason."
    )


def test_every_caller_of_a_state_writer_refreshes_the_badge_after_the_write() -> None:
    callers = set().union(*(_callers(name) for _, name in STATE_WRITERS))
    assert callers == BADGE_HOOKED_CALLERS, (
        "A new caller of a line-state writer: it must call _refresh_review_badges after "
        "the write (VS-036 plan 3.2a), then be listed here."
    )
    for module, caller in sorted(BADGE_HOOKED_CALLERS):
        tree = ast.parse((SRC / module).read_text(encoding="utf-8"))
        calls = _call_lines(next(f for f in _functions(tree) if f.name == caller))
        writes = [calls[name] for _, name in STATE_WRITERS if name in calls]
        assert BADGE_HOOK in calls, f"{caller} never calls {BADGE_HOOK} (VS-036 plan 3.2a)"
        assert calls[BADGE_HOOK] > max(writes), f"{caller} calls {BADGE_HOOK} before its write"
