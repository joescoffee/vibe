#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Pick the next backlog item and say which playbook it routes to.

The half of `autofix` that is worth having without its infrastructure: a queue, a priority, and a
named next action. What it does not do is decide anything a human owns -- `needs_human` items are
reported and skipped, because deleting source, moving a deployment origin and touching the user's
own transcripts are not an agent's calls.

Three playbooks are refused outright. `autopilot-full`, `autopilot-stack` and `autonomous-run`
each state as a precondition that `METACOG_MIN_CHARS` be raised or the metacognition Stop hook
disabled. In this repository that hook caught six "the guard is installed but detects nothing at
the highest-risk point" false greens in one day. A routing table that can emit them is a routing
table that can turn itself off, so the refusal is here in code rather than in the prose of
CLAUDE.md, which has already failed to prevent this class of thing three times.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BACKLOG = HERE / "backlog.json"
PLAYBOOKS = Path.home() / ".claude" / "skills" / "poteto-mode" / "playbooks"

BANNED = {"autopilot-full.md", "autopilot-stack.md", "autonomous-run.md"}


def load() -> list[dict]:
    if not BACKLOG.is_file():
        raise SystemExit(f"BLOCKED  {BACKLOG} is missing; nothing was picked")
    return json.loads(BACKLOG.read_text(encoding="utf-8"))["items"]


def night_branches() -> list[str]:
    """Night branches that have not landed, newest first.

    Read from git rather than remembered, because the thing being asked is what still exists.
    """
    listed = subprocess.run(["git", "for-each-ref", "--format=%(refname:short)", "refs/heads/improve/"],
                            cwd=ROOT, capture_output=True, text=True)
    if listed.returncode != 0:
        return []
    out = []
    for ref in listed.stdout.split():
        merged = subprocess.run(["git", "merge-base", "--is-ancestor", ref, "main"],
                                cwd=ROOT, capture_output=True)
        if merged.returncode != 0:
            out.append(ref)
    return sorted(out, reverse=True)


def backlog_ids_at(ref: str) -> set[str] | None:
    """The item ids in the backlog as that ref left it, or None when it cannot be read."""
    shown = subprocess.run(["git", "show", f"{ref}:scripts/improve/backlog.json"],
                           cwd=ROOT, capture_output=True, text=True)
    if shown.returncode != 0:
        return None
    try:
        return {i["id"] for i in json.loads(shown.stdout)["items"]}
    except (json.JSONDecodeError, KeyError, TypeError):
        return None


def closed_elsewhere(here: set[str], elsewhere: dict[str, set[str]], base: set[str]) -> dict[str, str]:
    """Items this backlog still lists that an unlanded night branch has already closed.

    `base` is the backlog as trunk has it, and it is what makes the question answerable. Absent
    from a night branch means one of two things: that night closed it, or this branch added it
    after that night diverged. Only the first is a closure. The first version left `base` out and
    immediately skipped an item discovered three minutes earlier on this very branch.

    The backlog is this loop's memory and it lives on a branch. A night bases on main, so it
    cannot see what the night before finished: on 2026-10-07 the loop was handed
    `transcript-quality-fixtures`, which 2026-10-06 had completed, with routing that night had
    already corrected. Repeating the work would have duplicated five commits and conflicted with
    them. Until the night branches land, the only honest source for "already done" is the backlog
    those branches carry.
    """
    return {item: ref for ref, ids in elsewhere.items() for item in sorted((here & base) - ids)}


def check_routes(items: list[dict]) -> list[str]:
    """Every route must name a playbook that exists and is not banned."""
    problems = []
    for item in items:
        target = item["routes_to"]
        if target in BANNED:
            problems.append(f"{item['id']} routes to {target}, which is banned in this repository")
        elif not (PLAYBOOKS / target).is_file():
            problems.append(f"{item['id']} routes to {target}, which does not exist under {PLAYBOOKS}")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all", action="store_true", help="list the whole backlog")
    parser.add_argument("--check", action="store_true", help="validate every route and exit")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()

    if args.self_test:
        bad = [{"id": "probe", "routes_to": "autopilot-full.md"},
               {"id": "probe2", "routes_to": "no-such-playbook.md"}]
        problems = check_routes(bad)
        ok = len(problems) == 2 and "banned" in problems[0] and "does not exist" in problems[1]
        print(f"  {'ok' if ok else 'MISMATCH'}  a banned route and a missing route are both refused")
        good = check_routes(load())
        ok2 = good == []
        print(f"  {'ok' if ok2 else 'MISMATCH'}  the real backlog routes cleanly" + ("" if ok2 else f": {good}"))
        cases = [
            ("an item closed on an unlanded night is skipped",
             {"a", "b"}, {"improve/1006": {"a"}}, {"a", "b"}, {"b": "improve/1006"}),
            ("an item still open everywhere is offered",
             {"a", "b"}, {"improve/1006": {"a", "b"}}, {"a", "b"}, {}),
            ("no night branches means nothing is skipped",
             {"a", "b"}, {}, {"a", "b"}, {}),
            ("two nights, the newer one's closure counts too",
             {"a", "b", "c"}, {"improve/1006": {"a", "b"}, "improve/1007": {"a", "b", "c"}},
             {"a", "b", "c"}, {"c": "improve/1006"}),
            # The case that caught the first version. `new` is not in trunk and not on the other
            # night, because this branch discovered it. That is not a closure.
            ("an item this branch just added is not treated as closed",
             {"a", "new"}, {"improve/1006": {"a"}}, {"a"}, {}),
            ("a closure and a discovery at once are told apart",
             {"a", "b", "new"}, {"improve/1006": {"a"}}, {"a", "b"}, {"b": "improve/1006"}),
        ]
        ok3 = True
        for name, here, elsewhere, base, want in cases:
            got = closed_elsewhere(here, elsewhere, base)
            good = got == want
            ok3 &= good
            print(f"  {'ok' if good else 'MISMATCH'}  {name}" + ("" if good else f": {got} != {want}"))

        # The real repository, which is the case that caused this: if a night branch exists and
        # has closed something, the live backlog must not offer it.
        live = {i["id"] for i in load()}
        real = {ref: ids for ref in night_branches() if (ids := backlog_ids_at(ref)) is not None}
        print(f"  unlanded night branches seen: {sorted(real) or 'none'}")
        for item_id, ref in closed_elsewhere(live, real, backlog_ids_at("main") or set()).items():
            print(f"  would skip {item_id} (closed on {ref})")

        print(f"self-test: {'PASS' if ok and ok2 and ok3 else 'FAIL'}")
        return 0 if (ok and ok2 and ok3) else 1

    items = load()
    problems = check_routes(items)
    if problems:
        for p in problems:
            print(f"BLOCKED  {p}", file=sys.stderr)
        return 2
    if args.check:
        print(f"ok  {len(items)} items, every route resolves and none is banned")
        return 0

    here = {i["id"] for i in items}
    elsewhere = {ref: ids for ref in night_branches()
                 if (ids := backlog_ids_at(ref)) is not None}
    done = closed_elsewhere(here, elsewhere, backlog_ids_at("main") or set())
    for item_id, ref in done.items():
        print(f"skipping {item_id}: already closed on {ref}, which has not landed yet")
    if done:
        print()

    agent_items = [i for i in items if not i["needs_human"] and i["id"] not in done]
    human_items = [i for i in items if i["needs_human"] and i["id"] not in done]

    if args.all:
        for item in items:
            owner = "HUMAN" if item["needs_human"] else "agent"
            print(f"  {owner}  {item['id']:28} {item['class']:20} -> {item['routes_to']}")
        print(f"\n{len(agent_items)} an agent may start, {len(human_items)} need a decision first")
        return 0

    waiting = [i for i in agent_items if not i.get("blocked_by")]
    if not waiting:
        # Empty and blocked read differently on purpose.
        if agent_items:
            print("BLOCKED  every agent-startable item is blocked:")
            for item in agent_items:
                print(f"           {item['id']}: {item['blocked_by']}")
            return 2
        print("BLOCKED  nothing in the backlog is an agent's to start; "
              f"{len(human_items)} item(s) are waiting on a decision")
        return 2

    item = waiting[0]
    print(f"next: {item['id']}")
    print(f"  {item['title']}")
    print(f"  found:    {item['found']}")
    print(f"  class:    {item['class']}")
    print(f"  playbook: {PLAYBOOKS / item['routes_to']}")
    print(f"\n  {item['detail']}")
    print(f"\n  Gate before committing:  uv run scripts/improve/evaluate.py")
    print(f"  ACCEPT exits 0, REJECT 1, BLOCKED 2.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
