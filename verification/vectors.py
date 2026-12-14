"""Emit decisions from the Dafny compiler's Python output for the Node replay."""
import hashlib
import json
from itertools import product

import _dafny
import Transcript as m
import Display as display

policy = m.default__
bits = (False, True)


def case(name, values, expected):
    print(json.dumps([name, values, expected]))


for flags in product(bits, repeat=7):
    for age, running, hourly in product((0, 299999, 300000, 300001), (0, 2, 3), (0, 9, 10)):
        args = (*flags[:5], age, *flags[5:], running, hourly)
        case("start", args, policy.CanStart(*args))

for mode, constructor in enumerate((m.Mode_Direct, m.Mode_Mention, m.Mode_Coordinator, m.Mode_Pipeline)):
    for role, another in product(range(3), bits):
        for sender, human, silent, mention, nxt, turns in product(*([bits] * 5), (0, 1, 5)):
            wake = m.Wake_Wake(human, silent, mention, nxt, turns)
            case("wake", [mode, role, another, sender, human, silent, mention, nxt, turns],
                 policy.WakeAllowed(constructor(), role == 0, role == 1, another or role == 1, sender, wake))

key = m.Key_Local(1)
other = m.Key_Foreign(2)
pair = m.Pair_Keys(key, key)
for sign, box in product(bits, repeat=2):
    offered = m.Pair_Keys(key if sign else other, key if box else other)
    case("pair", [sign, box], policy.AcceptKeys(pair, offered))

for consent, account, owners in product(bits, (0, 1), ([], [1], [1, 1], [1, 2], [2])):
    roster = _dafny.Map({
        m.End_End(m.Peer_Peer(m.Address_At(owner, i, 1), pair), i): m.Role_Member()
        for i, owner in enumerate(owners)
    })
    case("trust", [consent, account, owners], policy.FullRoom(consent, account, roster))

for depth, account, device, agent in product((1, 2, 3), (1, 2), (1, 2), (1, 2)):
    case("route", [depth, account, device, agent],
         policy.Reaches(m.Address_At(1, 1, 1), depth, m.Address_At(account, device, agent)))

for flags in product(bits, repeat=9):
    case("send", flags, policy.MayPlace(*flags))

for flags in product(bits, repeat=2):
    case("legacy", flags, policy.LegacyDisplay(*flags))

seats = list(product((0, 1, 2), bits, bits))
for count in range(3):
    for slots in product(seats, repeat=count):
        ends = _dafny.Seq([m.Seat_Seat(*s) for s in slots])
        for viewer in ("person", 0, 1, 2):
            person = viewer == "person"
            sight = policy.Visibility(ends, person, 0 if person else viewer)
            case("sight", [slots, viewer], type(sight).__name__.split("_")[-1].lower())

for flags in product(bits, repeat=3):
    case("direct", flags, policy.DirectTrust(*flags))

for a in range(256):
    b = (197*a + 101) % 256
    raw = bytes([a])*1952 + bytes([b])*1184
    fingerprint = hashlib.sha256(raw).digest()[:20]
    ds = display.default__.Accumulate(_dafny.Seq(list(fingerprint))).digits
    encoded = bytes(display.default__.Spelling(ds)).decode("ascii")
    case("fingerprint", [a, b], encoded)
    digest = hashlib.sha256(b"modelhum key code v2\n" + raw).digest()
    digits = "".join(map(str, display.default__.Code(_dafny.Seq(list(digest)))))
    case("comparison", [a, b], " ".join(digits[i:i+4] for i in range(0,40,4)))
