"""Fictional demonstration cases and the built-in oncology indicator catalogue."""

import json
import sqlite3

from .database import now


BUILTIN_PANELS = {
    "肿瘤标志物": [
        ("CEA", "ng/mL", 0, 5), ("CYFRA21-1", "ng/mL", 0, 3.3),
        ("NSE", "ng/mL", 0, 16.3), ("SCC", "ng/mL", 0, 1.5),
        ("CA125", "U/mL", 0, 35), ("CA19-9", "U/mL", 0, 37),
        ("CA15-3", "U/mL", 0, 25), ("AFP", "ng/mL", 0, 7),
    ],
    "血常规": [
        ("WBC", "×10^9/L", 3.5, 9.5), ("ANC", "×10^9/L", 1.8, 6.3),
        ("Hb", "g/L", 115, 150), ("PLT", "×10^9/L", 125, 350),
    ],
    "肝肾功": [
        ("ALT", "U/L", 0, 40), ("AST", "U/L", 0, 40), ("TBIL", "μmol/L", 0, 21),
        ("Cr", "μmol/L", 44, 106), ("ALB", "g/L", 40, 55),
    ],
    "免疫治疗监测": [
        ("TSH", "mIU/L", 0.27, 4.2), ("FT4", "pmol/L", 12, 22),
        ("cTnI", "ng/mL", 0, 0.04), ("CRP", "mg/L", 0, 10),
    ],
    "影像评估": [("靶病灶总径", "mm", None, None)],
}
CATALOG = {name: (panel, unit, low, high) for panel, items in BUILTIN_PANELS.items()
           for name, unit, low, high in items}
PROVIDERS = [
    ("local_qwen", "本地千问 (Ollama / Qwen)", "http://127.0.0.1:11434/v1", "qwen2.5:7b", 1, 1),
    ("kimi", "Kimi (Moonshot AI)", "https://api.moonshot.cn/v1", "moonshot-v1-32k", 0, 0),
    ("deepseek", "DeepSeek", "https://api.deepseek.com/v1", "deepseek-chat", 0, 0),
    ("custom", "自定义 OpenAI 兼容模型", "http://127.0.0.1:1234/v1", "qwen2.5-14b-instruct", 1, 0),
]
COLLECTIONS = [
    ("肺癌分子分型与疗效", "#0f766e"), ("免疫相关不良反应", "#4338ca"),
    ("HER2 阳性乳腺癌", "#be185d"), ("消化道肿瘤随访", "#b45309"),
]
DATES = ["2026-01-06", "2026-02-17", "2026-03-31", "2026-05-12", "2026-06-23", "2026-08-04"]


def _json(value) -> str:
    return json.dumps(value, ensure_ascii=False)


def _regimen(conn, case_id, name, line, category, drugs, start, response, ae, stamp,
             *, end="", reason="", cycles=1):
    conn.execute("""
        INSERT INTO regimens(case_id,regimen_name,line_of_therapy,category,drugs_json,start_date,
            best_response,adverse_events_json,created_at,end_date,stop_reason,is_active,cycles)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    """, (case_id, name, line, category,
          _json([{"name": drug, "dose": dose, "frequency": interval} for drug, dose, interval in drugs]),
          start, response, _json([{"term": term, "grade": grade, "note": note} for term, grade, note in ae]),
          stamp, end, reason, int(not end), cycles))


def _series(conn, case_id, indicator, values, stamp, recists=()):
    panel, unit, low, high = CATALOG[indicator]
    labs = []
    for i, (day, value) in enumerate(zip(DATES, values, strict=True)):
        flag = ("high" if high is not None and value > high else
                "low" if low is not None and value < low else "normal")
        labs.append((case_id, day, panel, indicator, value, unit, low, high, flag,
                     recists[i] if recists else "", stamp))
    conn.executemany("""
        INSERT INTO lab_records(case_id,measured_date,panel_name,indicator_name,value_num,
            unit,ref_low,ref_high,flag,recist,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
    """, labs)


def _seed_cases(conn, stamp):
    baselines = [
        ("女", 57, "非小细胞肺癌（肺腺癌）", "肺癌", "IV期", "肺腺癌", ["EGFR 19del", "TP53突变"], 1,
         "一线奥希替尼获PR，出现新发肝病灶后改二线联合治疗。", "in_treatment"),
        ("男", 66, "局部晚期肺鳞癌", "肺癌", "IIIB期", "鳞状细胞癌", ["PD-L1 TPS 65%"], 1,
         "免疫联合化疗后靶病灶缩小，记录治疗期间甲状腺功能变化。", "in_treatment"),
        ("女", 48, "HER2阳性晚期乳腺癌", "乳腺癌", "IV期", "浸润性导管癌", ["HER2 3+", "HR-"], 0,
         "双靶联合化疗后影像达到CR，持续记录肿瘤标志物与治疗耐受性。", "follow_up"),
        ("男", 61, "转移性结直肠腺癌", "结直肠癌", "IV期", "中分化腺癌", ["KRAS G12D", "MSS"], 1,
         "FOLFOX联合贝伐珠单抗期间定期复查CEA与CA19-9。", "in_treatment"),
    ]
    trajectories = [
        {"CEA": [86.4, 39.2, 16.8, 13.1, 54.3, 32.8], "CYFRA21-1": [12, 6.8, 3.9, 3.4, 8, 5.3],
         "WBC": [6.4, 5.8, 6, 5.1, 5.8, 2.8], "ANC": [4.2, 3.7, 3.4, 3.1, 3.8, 1.6]},
        {"SCC": [8, 6.3, 4.2, 3.1, 2.2, 1.9], "WBC": [7.2, 4.2, 4.5, 3.8, 4.3, 5.1],
         "ANC": [5.1, 2.2, 2.4, 1.9, 2.4, 2.8], "TSH": [2.3, 3.1, 4, 5.2, 6.3, 5.8],
         "FT4": [17, 16.8, 16.4, 15.5, 14.1, 14.5], "cTnI": [0.01, 0.01, 0.02, 0.01, 0.02, 0.01]},
        {"CA15-3": [126, 89, 42, 24, 16, 12], "CEA": [42, 25, 12.6, 6.1, 3.4, 2.5],
         "WBC": [5.8, 4.1, 3.4, 4.2, 5, 5.6], "ANC": [3.6, 2.3, 1.7, 2.2, 2.9, 3.2]},
        {"CEA": [72, 53, 38, 26, 19, 14], "CA19-9": [154, 108, 77, 59, 41, 32],
         "WBC": [7, 5.4, 4.8, 4.3, 4.1, 4.4], "ANC": [4.5, 3.2, 2.8, 2.3, 2.1, 2.4]},
    ]
    imaging = [
        ([78, 52, 39, 38, 55, 50], ["", "PR", "PR", "PR", "PD", "SD"]),
        ([68, 55, 44, 39, 35, 32], ["", "SD", "PR", "PR", "PR", "PR"]),
        ([52, 34, 21, 12, 0, 0], ["", "PR", "PR", "PR", "CR", "CR"]),
        ([65, 58, 48, 42, 39, 37], ["", "SD", "SD", "PR", "PR", "PR"]),
    ]
    for i, baseline in enumerate(baselines):
        gender, age, diagnosis, cancer, stage, path, markers, ecog, summary, status = baseline
        collection = conn.execute("SELECT id FROM collections WHERE name=?", (COLLECTIONS[i][0],)).fetchone()[0]
        cid = conn.execute("""
            INSERT INTO cases(case_code,collection_id,starred,gender,age,diagnosis,cancer_type,stage,
                pathology,biomarkers,ecog_ps,diagnosis_date,last_followup_date,tags,summary,status,created_at,updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        """, (f"ONC-2026-{i + 1:04}", collection, int(i == 0), gender, age, diagnosis, cancer, stage,
              path, _json(markers), ecog, "2026-01-02", DATES[-1], _json(["虚构示例", cancer]),
              "【虚构教学病例】" + summary, status, stamp, stamp)).lastrowid
        for name, values in trajectories[i].items():
            _series(conn, cid, name, values, stamp)
        sizes, responses = imaging[i]
        _series(conn, cid, "靶病灶总径", sizes, stamp, responses)
        if i == 0:
            _regimen(conn, cid, "奥希替尼", "一线", "靶向治疗", [("奥希替尼", "80 mg", "qd po")],
                     DATES[0], "PR", [("皮疹", 1, "局限性皮疹")], stamp, end=DATES[4], reason="疾病进展(PD)")
            _regimen(conn, cid, "培美曲塞 + 卡铂", "二线", "联合方案",
                     [("培美曲塞", "500 mg/m²", "d1 q3w"), ("卡铂", "AUC 5", "d1 q3w")], "2026-06-25",
                     "SD", [("白细胞减少", 2, "复查血常规")], stamp, cycles=2)
        elif i == 1:
            _regimen(conn, cid, "信迪利单抗 + 白蛋白紫杉醇 + 卡铂", "一线", "联合方案",
                     [("信迪利单抗", "200 mg", "q3w"), ("白蛋白紫杉醇", "", "静滴"), ("卡铂", "", "静滴")],
                     DATES[0], "PR", [("亚临床甲状腺功能减退", 1, "TSH升高，FT4正常")], stamp, cycles=6)
        elif i == 2:
            _regimen(conn, cid, "曲妥珠单抗 + 帕妥珠单抗 + 多西他赛", "一线", "联合方案",
                     [("曲妥珠单抗", "", "q3w"), ("帕妥珠单抗", "", "q3w"), ("多西他赛", "", "q3w")],
                     DATES[0], "CR", [("乏力", 1, "轻度，无日常活动受限")], stamp, end=DATES[-1],
                     reason="完成预定疗程", cycles=6)
        else:
            _regimen(conn, cid, "FOLFOX + 贝伐珠单抗", "一线", "联合方案",
                     [(drug, "", "q2w") for drug in ("奥沙利铂", "亚叶酸钙", "氟尿嘧啶", "贝伐珠单抗")],
                     DATES[0], "PR", [("周围感觉神经病变", 1, "遇冷麻木")], stamp, cycles=10)
        for day, kind, title, content, recist in [
            (DATES[0], "mdt", "基线 MDT 讨论", f"## 虚构教学记录\n\n- 分期：{stage}\n- 分子特征：{'、'.join(markers)}", ""),
            (DATES[4], "imaging", "阶段性影像复评", f"### RECIST 1.1\n\n靶病灶总径 {sizes[4]} mm。", responses[4]),
            (DATES[-1], "reflection", "随访与科研记录", f"**随访小结**\n\n{summary}", responses[-1]),
        ]:
            conn.execute("""INSERT INTO clinical_notes(case_id,note_date,note_type,title,content,recist,
                            created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)""",
                         (cid, day, kind, title, content, recist, stamp, stamp))


def seed(conn: sqlite3.Connection) -> None:
    stamp = now()
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        order = 0
        for panel, items in BUILTIN_PANELS.items():
            for name, unit, low, high in items:
                conn.execute("""INSERT OR IGNORE INTO indicator_templates(panel_name,indicator_name,
                                unit,ref_low,ref_high,sort_order) VALUES (?,?,?,?,?,?)""",
                             (panel, name, unit, low, high, order))
                order += 1
        conn.executemany("""INSERT OR IGNORE INTO model_providers(id,display_name,base_url,model_name,
                            is_local,is_active) VALUES (?,?,?,?,?,?)""", PROVIDERS)
        if conn.execute("SELECT 1 FROM cases LIMIT 1").fetchone() is None:
            conn.executemany("INSERT OR IGNORE INTO collections(name,color,created_at) VALUES (?,?,?)",
                             [(name, color, stamp) for name, color in COLLECTIONS])
            _seed_cases(conn, stamp)
