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
from datetime import datetime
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


def is_closed(item: dict) -> bool:
    """Whether this item has been finished, by the only record that survives a night.

    `plans/improve/state.json` is rewritten at the start of every night, so the verdict a night
    recorded is gone by the next one. The picker's other closure signal was "absent from that
    branch's backlog", which worked on 2026-10-06 only because that night's agent happened to
    delete the entry by hand. Nothing in the loop requires that, so on 2026-10-09 the picker
    offered `feature-map-gaps` -- accepted and committed the night before, entry left in place.
    Closure now says so in the file, in git, on the branch that did the work.
    """
    return bool(item.get("closed"))


def open_ids(items: list[dict]) -> set[str]:
    """The ids still open. A deleted entry and a closed entry are both absent from this set,
    which is what lets `closed_elsewhere` treat either as a closure without knowing which."""
    return {i["id"] for i in items if not is_closed(i)}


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
    """The ids still OPEN in the backlog as that ref left it, or None when it cannot be read.

    Open rather than all, so a branch that closed an item in place is indistinguishable here from
    one that deleted the entry. Both mean "that night finished it", and `closed_elsewhere` wants
    the same answer for both.
    """
    shown = subprocess.run(["git", "show", f"{ref}:scripts/improve/backlog.json"],
                           cwd=ROOT, capture_output=True, text=True)
    if shown.returncode != 0:
        return None
    try:
        return open_ids(json.loads(shown.stdout)["items"])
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


def cmd_close(item_id: str, verdict: str | None, at: str | None = None) -> int:
    """Write the closure into the backlog, where the next night will read it.

    Idempotent on purpose (**principle-make-operations-idempotent**): closing an already-closed
    item with the same verdict reports and succeeds, because the caller is a nightly script that
    may be re-run after an interruption, and a second call must not become an error.
    """
    if verdict is None:
        print("BLOCKED  --close needs --verdict", file=sys.stderr)
        return 2
    raw = json.loads(BACKLOG.read_text(encoding="utf-8"))
    hit = next((i for i in raw["items"] if i["id"] == item_id), None)
    if hit is None:
        print(f"BLOCKED  no backlog item with id {item_id}", file=sys.stderr)
        return 2
    ref = at or "HEAD"
    resolved = subprocess.run(["git", "rev-parse", "--short=8", f"{ref}^{{commit}}"],
                              cwd=ROOT, capture_output=True, text=True)
    if resolved.returncode != 0:
        print(f"BLOCKED  {ref} is not a commit in this repository", file=sys.stderr)
        return 2
    commit = resolved.stdout.strip()
    # Which branches contain that commit, so the record says where the work actually sits
    # rather than where the closure happened to be typed.
    contains = subprocess.run(["git", "branch", "--contains", commit, "--format=%(refname:short)"],
                              cwd=ROOT, capture_output=True, text=True).stdout.split()
    nights = [b for b in contains if b.startswith("improve/")]
    branch = min(nights) if nights else (contains[0] if contains else "?")
    if is_closed(hit):
        was = hit["closed"]
        if was.get("verdict") == verdict:
            print(f"ok  {item_id} was already closed {verdict} at {was.get('commit')} "
                  f"on {was.get('branch')}; nothing to do")
            return 0
        print(f"BLOCKED  {item_id} is already closed {was.get('verdict')} at {was.get('commit')}; "
              f"refusing to overwrite it with {verdict}", file=sys.stderr)
        return 2
    # `recorded` is when the closure was written, which is not always the night that did the
    # work -- an item finished before this mechanism existed is closed retroactively with --at.
    hit["closed"] = {"verdict": verdict, "commit": commit, "branch": branch,
                     "recorded": datetime.now().strftime("%Y-%m-%d")}
    BACKLOG.write_text(json.dumps(raw, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"closed {item_id}: {verdict} at {commit} on {branch}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all", action="store_true", help="list the whole backlog")
    parser.add_argument("--check", action="store_true", help="validate every route and exit")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--close", metavar="ID",
                        help="record an item as finished, so no later night offers it again")
    parser.add_argument("--verdict", choices=("ACCEPT", "REJECT", "BLOCKED"),
                        help="required with --close")
    parser.add_argument("--at", metavar="COMMIT",
                        help="the commit that did the work, when it is not HEAD "
                             "(closing an item finished on an earlier night)")
    args = parser.parse_args()

    if args.close:
        return cmd_close(args.close, args.verdict, args.at)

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
        # The new half: closure stated in the file, and the equivalence the design rests on --
        # a branch that closed an item in place must be indistinguishable, here, from one that
        # deleted the entry. If that ever stops holding, `closed_elsewhere` silently stops
        # skipping in-place closures and a finished item is offered again.
        shape = [
            ("an item with no closed key is open", {"id": "a"}, False),
            ("an item with a closed record is closed",
             {"id": "a", "closed": {"verdict": "ACCEPT", "commit": "deadbeef"}}, True),
            ("an empty closed record does not count as closed", {"id": "a", "closed": {}}, False),
        ]
        ok4 = True
        for name, item, want in shape:
            got = is_closed(item)
            good = got == want
            ok4 &= good
            print(f"  {'ok' if good else 'MISMATCH'}  {name}" + ("" if good else f": {got} != {want}"))

        deleted = [{"id": "a"}]
        in_place = [{"id": "a"}, {"id": "b", "closed": {"verdict": "ACCEPT", "commit": "c0ffee"}}]
        same = open_ids(deleted) == open_ids(in_place) == {"a"}
        ok4 &= same
        print(f"  {'ok' if same else 'MISMATCH'}  deleting an entry and closing it in place read alike")
        both = (closed_elsewhere({"a", "b"}, {"improve/1006": open_ids(deleted)}, {"a", "b"})
                == closed_elsewhere({"a", "b"}, {"improve/1006": open_ids(in_place)}, {"a", "b"})
                == {"b": "improve/1006"})
        ok4 &= both
        print(f"  {'ok' if both else 'MISMATCH'}  either shape of closure skips the item")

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

        print(f"self-test: {'PASS' if ok and ok2 and ok3 and ok4 else 'FAIL'}")
        return 0 if (ok and ok2 and ok3 and ok4) else 1

    items = load()
    problems = check_routes(items)
    if problems:
        for p in problems:
            print(f"BLOCKED  {p}", file=sys.stderr)
        return 2
    if args.check:
        shut = sum(1 for i in items if is_closed(i))
        print(f"ok  {len(items)} items ({len(items) - shut} open, {shut} closed), "
              "every route resolves and none is banned")
        return 0

    shut = [i for i in items if is_closed(i)]
    for item in shut:
        c = item["closed"]
        print(f"skipping {item['id']}: closed {c.get('verdict')} at {c.get('commit')} "
              f"on {c.get('branch')}")

    here = open_ids(items)
    elsewhere = {ref: ids for ref in night_branches()
                 if (ids := backlog_ids_at(ref)) is not None}
    done = closed_elsewhere(here, elsewhere, backlog_ids_at("main") or set())
    for item_id, ref in done.items():
        print(f"skipping {item_id}: already closed on {ref}, which has not landed yet")
    if done or shut:
        print()

    skip = done.keys() | {i["id"] for i in shut}
    agent_items = [i for i in items if not i["needs_human"] and i["id"] not in skip]
    human_items = [i for i in items if i["needs_human"] and i["id"] not in skip]

    if args.all:
        for item in items:
            owner = "closed" if is_closed(item) else ("HUMAN" if item["needs_human"] else "agent")
            print(f"  {owner:6}  {item['id']:34} {item['class']:20} -> {item['routes_to']}")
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
