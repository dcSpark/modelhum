#!/usr/bin/env python3
import pathlib, re, sys

WANTED = {
    "conversations": "MessageIcon",
    "devices": "DecentralizedAgentsIcon",
    "agents": "AgentsIcon",
    "agent": "AIAgentIcon",
    "person": "UserIcon",
    "settings": "ToolsIcon",
    "install": "DownloadIcon",
    "copy": "CopyIcon",
    "check": "CheckCircleFillIcon",
    "plus": "PlusIcon",
    "trash": "TrashIcon",
    "edit": "PencilEditIcon",
    "terminal": "TerminalIcon",
    "lock": "LockIcon",
    "globe": "GlobeIcon",
    "link": "ExternalLinkIcon",
    "close": "CrossIcon",
    "info": "InfoIcon",
    "warning": "WarningIcon",
    "more": "MoreHorizontalIcon",
    "sparkles": "SparklesIcon",
    "history": "HistoryIcon",
    "google": "LogoGoogle",
    "github": "GitIcon",
    "discord": "DiscordOutlineIcon",
}
KEBAB = ["strokeLinejoin", "strokeLinecap", "strokeWidth", "strokeMiterlimit", "strokeOpacity", "strokeDasharray", "clipRule", "fillRule", "clipPath", "fillOpacity"]

def svg_of(source: str, component: str) -> str:
    start = re.search(r"export const %s\b" % re.escape(component), source)
    if not start:
        raise SystemExit(f"{component} is not in the icon file")
    body = source[start.start():]
    svg = body[body.index("<svg"): body.index("</svg>") + len("</svg>")]
    svg = re.sub(r"\s(?:className|style|height|width|aria-hidden|role|xmlns)=(\{\{.*?\}\}|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|\"[^\"]*\")", "", svg, flags=re.S)
    svg = re.sub(r"\s\{\.\.\.\w+\}", "", svg)
    if re.search(r"=\{", svg):
        raise SystemExit(f"{component} has an attribute this script does not understand: {re.search(r'[a-zA-Z]+=\\{[^}]*\\}', svg).group(0)}")
    for name in KEBAB:
        svg = svg.replace(f"{name}=", re.sub(r"([A-Z])", lambda m: "-" + m.group(1).lower(), name) + "=")
    svg = re.sub(r"current[cC]olor", "black", svg)
    svg = re.sub(r"\s+", " ", svg).replace("> <", "><").replace(" />", "/>").replace(" >", ">")
    return svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"', 1)

def main() -> None:
    source = pathlib.Path(sys.argv[1]).read_text()
    lines = ["enum IconSVG {"]
    for name, component in WANTED.items():
        svg = svg_of(source, component)
        # A colour such as fill="#4285F4" would end a string written as #"..."#, so two marks are used.
        assert '"##' not in svg and "\\" not in svg
        lines.append(f'  static let {name} = ##"{svg}"##')
    lines += ["}", ""]
    out = pathlib.Path(__file__).resolve().parent.parent / "Sources" / "Handoff" / "Icons.swift"
    out.write_text("\n".join(lines))
    print(f"wrote {len(WANTED)} icons to {out}")

main()
