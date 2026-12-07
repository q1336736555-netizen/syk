from collections import Counter, defaultdict
from datetime import date
from sqlite3 import Connection
from typing import Annotated

from fastapi import APIRouter, Depends

from ..database import get_research_db
from ..deidentify import sealed_cohort
from ..exporter import best_response
from ..schemas import RecordId, Status

router = APIRouter(tags=["analytics"])


def _pfs_observation(case):
    # First-line follow-up interval. Only dated evidence can establish progression.
    starts = [r["start_date"] for r in case["regimens"] if r["start_date"]]
    if not starts:
        return None
    start = min(starts)
    assessments = [(lab["measured_date"], lab["recist"]) for lab in case["lab_records"]]
    assessments.extend((note["note_date"], note["recist"]) for note in case["clinical_notes"])
    progression = [d for d, response in assessments if response == "PD" and d >= start]
    pd_reasons = {"pd", "疾病进展(pd)", "疾病进展", "进展", "临床进展", "影像学进展"}
    progression.extend(r["end_date"] for r in case["regimens"]
                       if r["end_date"] >= start and r["stop_reason"].strip().lower() in pd_reasons)
    followup = [d for d, response in assessments if response in ("CR", "PR", "SD") and d >= start]
    if case["last_followup_date"] >= start:
        followup.append(case["last_followup_date"])
    end = min(progression) if progression else max(followup, default=None)
    if not end:
        return None
    try:
        days = (date.fromisoformat(end) - date.fromisoformat(start)).days
    except ValueError:
        return None
    return (days, bool(progression))


def _pfs(cases):
    observations = [item for case in cases if (item := _pfs_observation(case)) is not None]
    by_day = defaultdict(Counter)
    for days, progressed in observations:
        by_day[days][progressed] += 1
    at_risk, survival, median = len(observations), 1.0, None
    for day, counts in sorted(by_day.items()):
        survival *= 1 - counts[True] / at_risk
        if median is None and survival <= 0.5:
            median = day
        at_risk -= counts.total()
    return {"origin": "first_regimen_start", "event": "documented_progression",
            "observed": len(observations), "progressed": sum(event for _, event in observations),
            "censored": sum(not event for _, event in observations), "median_days": median}


@router.get("/analytics/overview")
def overview(conn: Annotated[Connection, Depends(get_research_db)], collection_id: RecordId | None = None,
             status: Status | None = None, cancer_type: str | None = None):
    conn.execute("BEGIN")
    ids = [row[0] for row in conn.execute(
        """SELECT id FROM cases WHERE (:collection IS NULL OR collection_id=:collection)
           AND (:status IS NULL OR status=:status) AND (:cancer IS NULL OR cancer_type=:cancer)
           ORDER BY case_code""", {"collection": collection_id, "status": status, "cancer": cancer_type})]
    cases = sealed_cohort(conn, ids)
    responses = Counter(best_response(case) for case in cases)
    evaluable = sum(responses[key] for key in ("CR", "PR", "SD", "PD"))
    orr = responses["CR"] + responses["PR"]
    dcr = orr + responses["SD"]
    trends = defaultdict(list)
    for case in cases:
        for lab in case["lab_records"]:
            if lab["value_num"] is not None:
                trends[(lab["indicator_name"], lab["unit"])].append({
                    "case_code": case["case_code"], "date": lab["measured_date"],
                    "value": lab["value_num"], "flag": lab["flag"],
                })
    return {
        "total_cases": len(cases), "by_status": Counter(c["status"] for c in cases),
        "by_cancer_type": Counter(c["cancer_type"] for c in cases),
        "best_recist_counts": responses, "evaluable_cases": evaluable, "orr_count": orr,
        "dcr_count": dcr, "orr": orr / evaluable if evaluable else None,
        "dcr": dcr / evaluable if evaluable else None, "pfs": _pfs(cases),
        "lab_trends": [{"indicator_name": name, "unit": unit,
                        "points": sorted(points, key=lambda p: (p["date"], p["case_code"]))}
                       for (name, unit), points in sorted(trends.items())],
    }
