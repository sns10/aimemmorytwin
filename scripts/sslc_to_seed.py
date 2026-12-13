"""Convert the Kerala SSLC chemistry question bank into a MemoryTwin migration.

Usage:
  python scripts/sslc_to_seed.py "<SSLC folder>" supabase/migrations/<file>.sql

Reads   <SSLC folder>/Book source (App import)/json/chapter1..7.json
        <SSLC folder>/App import (Phase 1)/basics_mcq_ch3-7/basics_{mcq,sc}.json
Writes  one SQL file that replaces all chemistry content with the SSLC syllabus.

Mapping
  unit            -> chapters
  topic           -> concepts (prerequisite = previous topic in the chapter)
  theory card     -> lesson_content (reading)
  MCQ             -> questions        (auto-marked, feeds the BKT engine)
  1-mark answer   -> topic_activities (flashcard)
  2-4 mark answer -> assignments      (AI graded against the model answer)
Figures are kept as [[fig:data:image/svg+xml,...]] lines, rendered by RichText.
"""

import html
import json
import re
import sys
import uuid
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote

NS = uuid.UUID("6d656d6f-7279-7477-696e-737373736c63")  # fixed, so ids are stable across runs
SUB = str.maketrans("0123456789+-=()nx", "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₙₓ")
SUP = str.maketrans("0123456789+-=()n", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿ")
DIFF = {"easy": 0.3, "medium": 0.5, "hard": 0.7}


def uid(*parts: str) -> str:
    return str(uuid.uuid5(NS, "/".join(parts)))


class _Text(HTMLParser):
    """HTML -> plain text: sub/sup to Unicode, lists to bullets, tables to rows."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.mode: str | None = None  # "sub" | "sup"
        self.cell = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ("sub", "sup"):
            self.mode = tag
        elif tag in ("br", "p", "div", "h3", "h4", "tr", "ul", "ol"):
            self.out.append("\n")
            self.cell = 0
        elif tag == "li":
            self.out.append("\n• ")
        elif tag in ("td", "th"):
            if self.cell:
                self.out.append(" | ")
            self.cell += 1
        elif tag == "img" and (a.get("src") or "").startswith("data:image/svg+xml,"):
            self.out.append(f"\n[[fig:{a['src']}]]\n")

    def handle_endtag(self, tag):
        if tag in ("sub", "sup"):
            self.mode = None
        elif tag in ("p", "div", "h3", "h4", "table", "ul", "ol"):
            self.out.append("\n")

    def handle_data(self, data):
        if self.mode == "sub":
            data = data.translate(SUB)
        elif self.mode == "sup":
            data = data.translate(SUP)
        self.out.append(data)


def to_text(s: str | None) -> str:
    if not s:
        return ""
    # Inline <svg> (outside an <img>) cannot be rendered safely as text; wrap it as a figure.
    s = re.sub(
        r"(?<!svg\+xml,)<svg\b.*?</svg>",  # skip SVGs already inside an <img src="data:...">.
        lambda m: "<img src=\"data:image/svg+xml," + m.group(0).replace('"', "'").replace("#", "%23") + "\">",
        s,
        flags=re.S,
    )
    p = _Text()
    p.feed(s)
    text = html.unescape("".join(p.out))
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def fig(url: str | None) -> str:
    if not url or not url.startswith("data:image/svg+xml,"):
        return ""
    body = url.split(",", 1)[1]
    if body.lstrip().startswith("<svg"):
        return f"\n[[fig:{url}]]"
    # A few "figures" are really HTML tables; show them as text rows instead.
    return "\n" + to_text(unquote(body))


def topic_of(lesson_title: str) -> str:
    # "3. Finding the Block – Learn & basics" -> "Finding the Block"
    return re.sub(r"^\d+\.\s*", "", lesson_title.split(" – ")[0]).strip()


def q(s: str) -> str:
    """Dollar-quote a string for SQL."""
    tag = "$t$"
    i = 0
    while tag in s:
        i += 1
        tag = f"$t{i}$"
    return f"{tag}{s}{tag}"


def build(root: Path):
    jdir = root / "Book source (App import)" / "json"
    bdir = root / "App import (Phase 1)" / "basics_mcq_ch3-7"
    chapters = []  # dicts: id, name, summary, topics[]
    topics = {}  # name -> dict
    order = []

    for n in range(1, 8):
        d = json.loads((jdir / f"chapter{n}.json").read_text(encoding="utf-8"))
        title = re.sub(r"^Chapter \d+\W+", "", d["unit"]["title"]).strip()
        ch = {"id": uid("chapter", title), "name": title, "summary": d["unit"].get("description", ""),
              "sort": n, "topics": []}
        chapters.append(ch)
        theory = {}
        for l in d["lessons"]:
            if l.get("theory_html"):
                theory.setdefault(topic_of(l["title"]), []).append(l["theory_html"])
        for a in d["activities"]:
            t = a["topic"].strip()
            if t.lower() == "chapter test":
                continue  # mixed-topic 40-mark paper; no single concept to attach it to
            if t not in topics:
                topics[t] = {"id": uid("topic", t), "name": t, "chapter": ch, "theory": theory.get(t, []),
                             "mcq": [], "cards": [], "written": [], "objective": ""}
                ch["topics"].append(topics[t])
                order.append(t)
            T = topics[t]
            src = (a.get("source") or "").strip()
            if a.get("mode") != "self-check":
                opts = json.loads(a["options"]) if isinstance(a["options"], str) else a["options"]
                T["mcq"].append({"q": to_text(a["question"]) + fig(a.get("image_url")),
                                 "opts": [to_text(o) for o in opts], "ci": int(a["correct_index"]),
                                 "diff": DIFF.get(a.get("difficulty"), 0.5), "src": src,
                                 "exp": to_text(a.get("explanation"))})
            elif int(a.get("marks") or 1) == 1:
                T["cards"].append({"front": to_text(a["question"]) + fig(a.get("image_url")),
                                   "back": to_text(a.get("model_answer")), "raw": to_text(a["question"])})
            else:
                T["written"].append({"q": to_text(a["question"]) + fig(a.get("image_url")),
                                     "ans": to_text(a.get("model_answer")), "marks": int(a["marks"]),
                                     "src": src})

    # MCQ versions of the 1-mark basics for chapters 3-7, matched to topics by lesson title.
    sc = json.loads((bdir / "basics_sc.json").read_text(encoding="utf-8"))
    mcq = {m["id"]: m["config"] for m in json.loads((bdir / "basics_mcq.json").read_text(encoding="utf-8"))}
    unmatched = 0
    for s in sc:
        t = topic_of(s["lesson"])
        c = mcq.get(s["id"])
        if t not in topics or not c:
            unmatched += 1
            continue
        topics[t]["mcq"].append({"q": to_text(c["question"]), "opts": [to_text(o) for o in c["options"]],
                                 "ci": int(c["correctIndex"]), "diff": 0.3, "src": "",
                                 "exp": to_text(c.get("explanation"))})

    for i, name in enumerate(order):
        T = topics[name]
        T["sort"] = i + 1
        chs = T["chapter"]["topics"]
        k = chs.index(T)
        T["prereq"] = chs[k - 1]["id"] if k else None
        # Later topics in a chapter build on earlier ones, so they start a little harder.
        T["difficulty"] = round(0.4 + 0.3 * k / max(1, len(chs) - 1), 2)
        first = T["theory"][0] if T["theory"] else ""
        m = re.search(r"<p>(.*?)</p>", first, re.S)
        T["objective"] = to_text(m.group(1))[:300] if m else ""
    return chapters, [topics[n] for n in order], unmatched


def sql(chapters, topics) -> str:
    out = [
        "-- Kerala SSLC Chemistry content, generated by scripts/sslc_to_seed.py. Do not edit by hand.",
        "-- Replaces the old 26-topic syllabus. Deleting the old concepts cascades to their",
        "-- questions, lessons, assignments, activities, knowledge states, events and submissions.",
        "BEGIN;",
        "DELETE FROM public.recommendation_events;",
        "DELETE FROM public.concepts;",
        "DELETE FROM public.chapters;",
        "INSERT INTO public.subjects (name, description, sort_order)",
        "  SELECT 'Chemistry', 'Kerala SSLC Chemistry (Class 10)', 0",
        "  WHERE NOT EXISTS (SELECT 1 FROM public.subjects);",
        "UPDATE public.subjects SET name = 'Chemistry', description = 'Kerala SSLC Chemistry (Class 10)';",
        "",
    ]
    subj = "(SELECT id FROM public.subjects ORDER BY sort_order LIMIT 1)"
    for c in chapters:
        out.append(f"INSERT INTO public.chapters (id, subject_id, name, summary, sort_order) VALUES "
                   f"('{c['id']}', {subj}, {q(c['name'])}, {q(c['summary'])}, {c['sort']});")
    out.append("")

    for t in topics:
        head = t["mcq"][0] if t["mcq"] else None
        if head is None:
            raise SystemExit(f"Topic has no MCQ for the concept's headline question: {t['name']}")
        tags = "ARRAY[" + ",".join(q(s) for s in sorted({m["src"] for m in t["mcq"] if m["src"]})[:4]) + "]::text[]"
        out.append(
            "INSERT INTO public.concepts (id, name, subject, difficulty, question, options, correct_index, "
            "sort_order, chapter_id, learning_objectives, p_init, p_learn, p_guess, p_slip, concept_tags) VALUES "
            f"('{t['id']}', {q(t['name'])}, 'Chemistry', {t['difficulty']}, {q(head['q'])}, "
            f"{q(json.dumps(head['opts'], ensure_ascii=False))}::jsonb, {head['ci']}, {t['sort']}, "
            f"'{t['chapter']['id']}', {q(t['objective'])}, 0.15, 0.12, 0.22, 0.10, {tags});"
        )
    for t in topics:
        if t["prereq"]:
            out.append(f"UPDATE public.concepts SET prerequisite_id = '{t['prereq']}' WHERE id = '{t['id']}';")
    out.append("")

    for t in topics:
        for i, body in enumerate(t["theory"]):
            text = to_text(body)
            mins = max(3, min(12, len(text.split()) // 120))
            out.append(f"INSERT INTO public.lesson_content (concept_id, kind, title, body, duration_min, sort_order) "
                       f"VALUES ('{t['id']}', 'reading', {q('Read: ' + t['name'])}, {q(text)}, {mins}, {i + 1});")
    out.append("")

    for t in topics:
        for i, m in enumerate(t["mcq"]):
            tags = f"ARRAY[{q(m['src'])}]::text[]" if m["src"] else "'{}'::text[]"
            out.append("INSERT INTO public.questions (concept_id, question, options, correct_index, difficulty, "
                       "tags, explanation, sort_order) VALUES "
                       f"('{t['id']}', {q(m['q'])}, {q(json.dumps(m['opts'], ensure_ascii=False))}::jsonb, {m['ci']}, "
                       f"{m['diff']}, {tags}, {q(m['exp']) if m['exp'] else 'NULL'}, {i + 1});")
    out.append("")

    for t in topics:
        # Easiest first, so the first assignment a student meets is a 2-marker.
        for w in sorted(t["written"], key=lambda w: w["marks"]):
            title = f"{w['marks']}-mark question" + (f" · {w['src']}" if w["src"] else "")
            rubric = (f"Out of {w['marks']} marks. Award marks for each point that matches the model answer.\n"
                      f"Model answer: {w['ans']}")
            out.append(f"INSERT INTO public.assignments (concept_id, title, prompt, rubric, difficulty) VALUES "
                       f"('{t['id']}', {q(title)}, {q(w['q'])}, {q(rubric)}, {0.35 + 0.15 * w['marks']:.2f});")
    out.append("")

    for t in topics:
        mcq_q = {m["q"] for m in t["mcq"]}
        cards = [c for c in t["cards"] if c["back"] and len(c["back"]) <= 240 and c["raw"] not in mcq_q]
        cards += [c for c in t["cards"] if c["back"] and len(c["back"]) <= 240 and c["raw"] in mcq_q]
        for i, c in enumerate(cards[:12]):
            payload = json.dumps({"front": c["front"], "back": c["back"]}, ensure_ascii=False)
            out.append(f"INSERT INTO public.topic_activities (concept_id, kind, payload, sort_order) "
                       f"VALUES ('{t['id']}', 'flashcard', {q(payload)}::jsonb, {i + 1});")
    out += [
        "",
        "-- Every existing student starts each new topic at its prior.",
        "INSERT INTO public.knowledge_states (student_id, concept_id, mastery_probability, memory_stability, next_revision_at)",
        "SELECT s.id, c.id, c.p_init, 1.0, now() FROM public.students s CROSS JOIN public.concepts c",
        "ON CONFLICT (student_id, concept_id) DO NOTHING;",
        "-- Real cohort numbers only: nobody has studied the new topics yet.",
        "INSERT INTO public.cohort_topic_stats (concept_id, peers_completed, top_achievers_completed)",
        "SELECT id, 0, 0 FROM public.concepts ON CONFLICT (concept_id) DO NOTHING;",
        "COMMIT;",
        "",
    ]
    return "\n".join(out)


if __name__ == "__main__":
    chapters, topics, unmatched = build(Path(sys.argv[1]))
    Path(sys.argv[2]).write_text(sql(chapters, topics), encoding="utf-8")
    print(f"chapters {len(chapters)}  topics {len(topics)}  unmatched basics {unmatched}")
    for c in chapters:
        print(f"  {c['name']}: {len(c['topics'])} topics")
    for t in topics:
        print(f"    {t['sort']:>2} {t['name'][:48]:<48} mcq {len(t['mcq']):>3}  written {len(t['written']):>3}  "
              f"cards {len(t['cards']):>3}  theory {len(t['theory'])}")
