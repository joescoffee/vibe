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
import os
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
    record = item.get("closed")
    if not isinstance(record, dict):
        # A hand-written `"closed": "done"` is truthy but has no verdict. Treating it as closed
        # would retire an item on a typo, and `.get` on it crashes the picker.
        return False
    return record.get("verdict") == "ACCEPT"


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


def backlog_ids_at(ref: str, open_only: bool = True) -> set[str] | None:
    """The ids in the backlog as that ref left it, or None when it cannot be read.

    Two callers want two different questions, and the first version of this answered both with
    `open_only=True`, which was wrong for one of them.

    `elsewhere` asks "is it still open over there": open ids, so a branch that closed an item in
    place is indistinguishable from one that deleted the entry. Both mean that night finished it.

    `base` asks "had trunk heard of this item when that branch forked", which is membership, not
    closure. With open ids it silently answered no for anything trunk had closed, exempting
    exactly the items that most need the rule -- a closure landing on main would hand back the
    symptom this whole mechanism exists to stop. It is read at `fork_point(ref)` and never at
    trunk's tip; `closed_elsewhere` says why.
    """
    shown = subprocess.run(["git", "show", f"{ref}:scripts/improve/backlog.json"],
                           cwd=ROOT, capture_output=True, text=True)
    if shown.returncode != 0:
        return None
    try:
        items = json.loads(shown.stdout)["items"]
        return open_ids(items) if open_only else {i["id"] for i in items}
    except (json.JSONDecodeError, KeyError, TypeError):
        return None


def fork_point(ref: str) -> str | None:
    """Where `ref` left trunk, or None when git cannot say.

    `merge-base` is the whole of the 2026-10-09 fix. It answers what trunk held when that night
    started, which is the only reading under which "absent from that branch" means anything.
    """
    found = subprocess.run(["git", "merge-base", "main", ref],
                           cwd=ROOT, capture_output=True, text=True)
    if found.returncode != 0:
        return None
    return found.stdout.strip() or None


def branch_views() -> tuple[dict[str, set[str]], dict[str, set[str]]]:
    """Per unlanded night branch: the ids it still lists, and the ids trunk held when it forked.

    The two halves belong to one question and were cheap to compute apart, which is how they came
    apart. They are produced here rather than inline in `main()` so the self-test can reach the
    same pair production uses. A branch whose fork point or backlog cannot be read is dropped
    entirely: contributing no skips offers an item twice at worst, while guessing at a base
    retires it for good.
    """
    elsewhere: dict[str, set[str]] = {}
    bases: dict[str, set[str]] = {}
    for ref in night_branches():
        point = fork_point(ref)
        ids = backlog_ids_at(ref)
        base = backlog_ids_at(point, open_only=False) if point else None
        if ids is None or base is None:
            continue
        elsewhere[ref], bases[ref] = ids, base
    return elsewhere, bases


def closed_elsewhere(here: set[str], elsewhere: dict[str, set[str]],
                     bases: dict[str, set[str]]) -> dict[str, str]:
    """Items this backlog still lists that an unlanded night branch has already closed.

    A base is what makes the question answerable. Absent from a night branch means one of two
    things: that night closed it, or it was added after that night diverged. Only the first is a
    closure. The first version left the base out and immediately skipped an item discovered three
    minutes earlier on this very branch.

    The base is per branch, and that is the second half of the same lesson. One base read at
    trunk's tip was correct only while nothing had landed -- an invariant held by the repository's
    history and written down nowhere. The moment a night lands, trunk carries the items that night
    added and every older branch is missing them for the innocent reason that it forked first.
    Landing improve/1011 in a clone made the picker skip five items citing improve/1006, which had
    closed one of them; one of the four it invented was the item to fix this. So each branch is
    measured against `fork_point(ref)` -- what that branch could have known -- and never against
    whatever trunk has grown into since.

    The backlog is this loop's memory and it lives on a branch. A night bases on main, so it
    cannot see what the night before finished: on 2026-10-07 the loop was handed
    `transcript-quality-fixtures`, which 2026-10-06 had completed, with routing that night had
    already corrected. Repeating the work would have duplicated five commits and conflicted with
    them. Until the night branches land, the only honest source for "already done" is the backlog
    those branches carry.
    """
    return {item: ref
            for ref, ids in elsewhere.items()
            for item in sorted((here & bases.get(ref, set())) - ids)}

def skipped(items: list[dict], elsewhere: dict[str, set[str]],
            bases: dict[str, set[str]]) -> dict[str, str]:
    """Every id the picker must not offer, mapped to the reason it prints.

    This exists as a function because it did not, and that was the hole. The self-test exercised
    `is_closed`, `open_ids` and `closed_elsewhere` as pure functions and never ran `main()`, so
    every wire between them was unasserted. Changing one token in `main()` --
    `skip = done.keys() | {...}` to `skip = done.keys()` -- reinstated the exact defect this
    mechanism was built to stop, printed "skipping feature-map-gaps" immediately above
    "next: feature-map-gaps", and left the self-test green with zero mismatches. A lever that
    cannot fail is not holding anything up.
    """
    out = {}
    for item in items:
        if is_closed(item):
            c = item["closed"]
            out[item["id"]] = (f"closed {c.get('verdict')} at {c.get('commit')} "
                               f"on {c.get('branch')}")
    for item_id, ref in closed_elsewhere(open_ids(items), elsewhere, bases).items():
        out.setdefault(item_id, f"already closed on {ref}, which has not landed yet")
    return out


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


def work_branch(commit: str) -> str:
    """Where the work sits, as a branch name.

    `min()` over branch-name strings was wrong three ways, and only looked right here because
    `improve/MMDD` happens to sort with topology inside one calendar year. It attributed a commit
    that had already landed on main to the oldest night that contains it; it would pick
    `improve/0101` over `improve/1231` for work done in December; and with the night branches
    deleted after landing it fell back to the alphabetically first local branch, naming something
    unrelated. Ancestry is the question, so ask git for ancestry.
    """
    landed = subprocess.run(["git", "merge-base", "--is-ancestor", commit, "main"],
                            cwd=ROOT, capture_output=True)
    if landed.returncode == 0:
        return "main"
    named = subprocess.run(["git", "name-rev", "--refs=refs/heads/improve/*", "--name-only",
                            commit], cwd=ROOT, capture_output=True, text=True)
    name = named.stdout.strip()
    if named.returncode == 0 and name and name != "undefined":
        return name.split("~")[0].split("^")[0]
    return "?"


def cmd_close(item_id: str, verdict: str | None, at: str | None = None) -> int:
    """Write the closure into the backlog, where the next night will read it.

    Idempotent on purpose (**principle-make-operations-idempotent**): closing an already-closed
    item with the same verdict reports and succeeds, because the caller is a nightly script that
    may be re-run after an interruption, and a second call must not become an error.

    ACCEPT only, and that is a safety property rather than a convenience. The planned wiring is
    `night.py finish --verdict <V>` calling this, and `finish` is handed whichever verdict the
    gate produced. A REJECT means the gate refused the change and `night.py` told the agent to
    `git checkout -- .`: the work is gone and the defect is still there. Closing on that verdict
    would retire the item from the queue for good, so this refuses it here -- before the wiring
    lands, not after.
    """
    if verdict is None:
        print("BLOCKED  --close needs --verdict", file=sys.stderr)
        return 2
    if verdict != "ACCEPT":
        print(f"BLOCKED  refusing to close an item on a {verdict} verdict. {verdict} means the "
              "work did not land, so the item is still open. Only ACCEPT closes.",
              file=sys.stderr)
        return 2
    if not BACKLOG.is_file():
        print(f"BLOCKED  {BACKLOG} is missing; nothing was closed", file=sys.stderr)
        return 2
    try:
        raw = json.loads(BACKLOG.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        print(f"BLOCKED  {BACKLOG} is not valid JSON ({exc}); nothing was closed", file=sys.stderr)
        return 2
    hits = [i for i in raw["items"] if i["id"] == item_id]
    if not hits:
        print(f"BLOCKED  no backlog item with id {item_id}", file=sys.stderr)
        return 2
    if len(hits) > 1:
        print(f"BLOCKED  {len(hits)} backlog items share the id {item_id}; "
              "closing one of them would be a guess", file=sys.stderr)
        return 2
    hit = hits[0]
    if is_closed(hit):
        was = hit["closed"]
        print(f"ok  {item_id} was already closed {was.get('verdict')} at {was.get('commit')} "
              f"on {was.get('branch')}; nothing to do")
        return 0
    if isinstance(hit.get("closed"), dict) and hit["closed"]:
        print(f"BLOCKED  {item_id} already carries a closed record "
              f"({hit['closed'].get('verdict')}); refusing to overwrite it", file=sys.stderr)
        return 2
    ref = at or "HEAD"
    resolved = subprocess.run(["git", "rev-parse", "--short=8", f"{ref}^{{commit}}"],
                              cwd=ROOT, capture_output=True, text=True)
    if resolved.returncode != 0:
        print(f"BLOCKED  {ref} is not a commit in this repository", file=sys.stderr)
        return 2
    commit = resolved.stdout.strip()
    # `recorded` is when the closure was written, which is not always the night that did the
    # work -- an item finished before this mechanism existed is closed retroactively with --at.
    hit["closed"] = {"verdict": verdict, "commit": commit, "branch": work_branch(commit),
                     "recorded": datetime.now().strftime("%Y-%m-%d")}
    # Temp file plus rename: `write_text` truncates first, so a kill or a full disk between the
    # truncate and the write left a short file, and every path then died on a JSONDecodeError
    # traceback instead of a BLOCKED. This file is the loop's memory.
    tmp = BACKLOG.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(raw, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, BACKLOG)
    print(f"closed {item_id}: {verdict} at {commit} on {hit['closed']['branch']}")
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

    if args.close is not None:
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
             {"a", "b"}, {"improve/1006": {"a"}}, {"improve/1006": {"a", "b"}},
             {"b": "improve/1006"}),
            ("an item still open everywhere is offered",
             {"a", "b"}, {"improve/1006": {"a", "b"}}, {"improve/1006": {"a", "b"}}, {}),
            ("no night branches means nothing is skipped",
             {"a", "b"}, {}, {}, {}),
            ("two nights, the newer one's closure counts too",
             {"a", "b", "c"}, {"improve/1006": {"a", "b"}, "improve/1007": {"a", "b", "c"}},
             {"improve/1006": {"a", "b", "c"}, "improve/1007": {"a", "b", "c"}},
             {"c": "improve/1006"}),
            # The case that caught the first version. `new` is not in trunk and not on the other
            # night, because this branch discovered it. That is not a closure.
            ("an item this branch just added is not treated as closed",
             {"a", "new"}, {"improve/1006": {"a"}}, {"improve/1006": {"a"}}, {}),
            ("a closure and a discovery at once are told apart",
             {"a", "b", "new"}, {"improve/1006": {"a"}}, {"improve/1006": {"a", "b"}},
             {"b": "improve/1006"}),
            # The 2026-10-09 finding, in the inputs a landing actually produces. Trunk holds `x`
            # because the night that invented it landed; improve/1006 forked before that and has
            # never heard of it, while improve/1012 forked after and closed `y`. One shared base
            # cannot produce this answer whichever value it is given -- read at trunk's tip it
            # blames improve/1006 for `x` too. A single-branch version of this case was written
            # first and dropped: scored against three candidate mutations of the formula it
            # killed nothing that the cases above do not already kill.
            ("each branch is measured against the trunk it forked from",
             {"a", "b", "x", "y"}, {"improve/1006": {"a"}, "improve/1012": {"a", "b", "x"}},
             {"improve/1006": {"a", "b"}, "improve/1012": {"a", "b", "x", "y"}},
             {"b": "improve/1006", "y": "improve/1012"}),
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
        pair = {"improve/1006": {"a", "b"}}
        both = (closed_elsewhere({"a", "b"}, {"improve/1006": open_ids(deleted)}, pair)
                == closed_elsewhere({"a", "b"}, {"improve/1006": open_ids(in_place)}, pair)
                == {"b": "improve/1006"})
        ok4 &= both
        print(f"  {'ok' if both else 'MISMATCH'}  either shape of closure skips the item")

        # `skipped` is the wiring, and the wiring is what had no test. Each case names an
        # id that must or must not be offered, which is the behaviour, not the mechanism.
        ACC = {"verdict": "ACCEPT", "commit": "c0ffee11", "branch": "improve/1008"}
        BOTH = {"improve/1006": {"a", "b"}}
        wiring = [
            ("a locally closed item is skipped",
             [{"id": "a", "closed": ACC}, {"id": "b"}], {}, {}, {"a"}),
            ("every item closed means every item is skipped",
             [{"id": "a", "closed": ACC}, {"id": "b", "closed": ACC}], {}, {}, {"a", "b"}),
            ("a REJECT record does not close anything",
             [{"id": "a", "closed": {"verdict": "REJECT", "commit": "c0ffee11"}}], {}, {}, set()),
            ("a BLOCKED record does not close anything",
             [{"id": "a", "closed": {"verdict": "BLOCKED", "commit": "c0ffee11"}}], {}, {}, set()),
            ("a non-dict closed value is not a closure",
             [{"id": "a", "closed": "done last tuesday"}], {}, {}, set()),
            ("local and cross-branch closures are both skipped",
             [{"id": "a", "closed": ACC}, {"id": "b"}, {"id": "c"}],
             {"improve/1006": {"c"}}, {"improve/1006": {"a", "b", "c"}}, {"a", "b"}),
            # A base is membership. An item trunk has closed is still an item trunk knows about,
            # so the cross-branch rule must still cover it.
            ("an item closed on trunk is still covered by the cross-branch rule",
             [{"id": "a"}, {"id": "b"}], {"improve/1006": {"a"}}, BOTH, {"b"}),
            # Characterization, and the reason the fork point is read with open_only=False. Drop
            # an id from a base and the cross-branch rule stops covering it -- which is what
            # passing trunk's *open* ids did for everything trunk had closed. Real main has no
            # closed item yet, so nothing here would have failed; this pins the consequence.
            ("an id missing from base is exempt from the cross-branch rule",
             [{"id": "a"}, {"id": "b"}], {"improve/1006": {"a"}}, {"improve/1006": {"a"}}, set()),
        ]
        ok5 = True
        for name, items_, elsewhere_, bases_, want in wiring:
            got = set(skipped(items_, elsewhere_, bases_))
            good = got == want
            ok5 &= good
            print(f"  {'ok' if good else 'MISMATCH'}  {name}" + ("" if good else f": {got} != {want}"))

        # work_branch against this repository. A mutation here used to pass the whole self-test,
        # because every assertion about --close was missing. Each probe degrades to n/a rather
        # than failing once the branch it names has landed or been deleted.
        ok6 = True
        for ref, want in (("main", "main"), ("bb63e086", "improve/1008")):
            found = subprocess.run(["git", "rev-parse", "--short=8", f"{ref}^{{commit}}"],
                                   cwd=ROOT, capture_output=True, text=True)
            if found.returncode != 0:
                print(f"  n/a   work_branch({ref}): not a commit in this clone")
                continue
            got = work_branch(found.stdout.strip())
            if want == "main" or got == want:
                good = got == want
            else:
                # The named night has landed; attribution to main is then the right answer.
                good = got == "main"
                want = "main"
            ok6 &= good
            print(f"  {'ok' if good else 'MISMATCH'}  work_branch({ref}) is {want}"
                  + ("" if good else f": got {got}"))

        ok3 = True
        for name, here, elsewhere, bases, want in cases:
            got = closed_elsewhere(here, elsewhere, bases)
            good = got == want
            ok3 &= good
            print(f"  {'ok' if good else 'MISMATCH'}  {name}" + ("" if good else f": {got} != {want}"))

        # The real repository, which is the case that caused this: if a night branch exists and
        # has closed something, the live backlog must not offer it.
        # Through `skipped`, the function production calls, with the same arguments. The first
        # version built its own query here -- all ids instead of open ids, and only the
        # cross-branch half -- so it reported this repository's one closed item as covered by the
        # cross-branch rule and attributed it to the branch the command was typed on. It was
        # describing a path production does not take.
        real, real_bases = branch_views()
        print(f"  unlanded night branches seen: {sorted(real) or 'none'}")
        # Every unlanded branch must contribute a readable fork point, because a branch that
        # does not is silently dropped from the rule and its closures are offered again.
        ok7 = sorted(real) == sorted(night_branches())
        print(f"  {'ok' if ok7 else 'MISMATCH'}  every unlanded night branch has a readable fork point")
        for ref in sorted(real):
            print(f"    {ref} forked at {(fork_point(ref) or '?')[:8]}, "
                  f"{len(real_bases[ref])} items in trunk's backlog there")
        # Say so when this repository cannot tell the two readings apart, rather than letting a
        # green line imply it checked. While every night forks at trunk's tip, a mutation that
        # reads trunk's tip instead of the fork point produces identical output here; only the
        # synthetic cases above separate them, and only a landing separates them for real.
        tip = subprocess.run(["git", "rev-parse", "main"], cwd=ROOT,
                             capture_output=True, text=True).stdout.strip()
        if real and all(fork_point(ref) == tip for ref in real):
            print("  n/a   every night still forks at trunk's tip, so nothing here distinguishes "
                  "a fork-point base from a trunk-tip one")
        for item_id, why in skipped(load(), real, real_bases).items():
            print(f"  would skip {item_id}: {why}")

        every = ok and ok2 and ok3 and ok4 and ok5 and ok6 and ok7
        print(f"self-test: {'PASS' if every else 'FAIL'}")
        return 0 if every else 1

    items = load()
    # Closed items keep their `routes_to` forever, and a playbook can be renamed or retired --
    # three are banned in this repository already. Validating a finished item's route would let
    # a dead entry block every pick, which deleting the entry never did.
    problems = check_routes([i for i in items if not is_closed(i)])
    if problems:
        for p in problems:
            print(f"BLOCKED  {p}", file=sys.stderr)
        return 2
    if args.check:
        shut = sum(1 for i in items if is_closed(i))
        print(f"ok  {len(items)} items ({len(items) - shut} open, {shut} closed), "
              "every route resolves and none is banned")
        return 0

    skip = skipped(items, *branch_views())
    for item_id, why in skip.items():
        print(f"skipping {item_id}: {why}")
    if skip:
        print()

    agent_items = [i for i in items if not i["needs_human"] and i["id"] not in skip]
    human_items = [i for i in items if i["needs_human"] and i["id"] not in skip]

    if args.all:
        for item in items:
            # The same skip map, so a cross-branch skip is not labelled `agent` two lines after
            # the picker said it was skipping it.
            owner = ("closed" if item["id"] in skip
                     else ("HUMAN" if item["needs_human"] else "agent"))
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
