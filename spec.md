# OncoVault (肿瘤临床病例与科研数据本地工作台) — Technical & UI Specification

## 1. Product Goal & Core Principles
OncoVault is a local-first Windows desktop application (`.exe`) designed for oncology clinicians to:
1. Record daily patient treatments, chemotherapy/targeted/immunotherapy regimens, lab & tumor marker values, imaging RECIST assessments, adverse events (CTCAE), and clinical notes.
2. Browse, search, filter, and review historical cases like an academic literature manager (Zotero-inspired 3-pane layout).
3. Export strictly de-identified structured datasets (`.xlsx` / `.csv`) for retrospective research and academic papers (SPSS / R / Python ready).
4. Interact with an integrated de-identified Clinical & Research Agent chat sidebar supporting **Kimi (Moonshot)**, **DeepSeek**, **Local Qwen (Ollama / OpenAI-compatible local endpoint)**, and custom OpenAI-compatible providers.

### Non-Negotiable Privacy & Security Guarantees
- **100% Local-First**: All application data resides in a local portable `data/` directory (`data/oncovault.db`, `data/attachments/`, `data/exports/`, `data/backups/`). No telemetry, no external cloud sync.
- **Physical Two-Layer PII Isolation**:
  - `patient_pii` table stores optional identifying fields (`patient_name`, `hospital_no`, `contact`, `id_last4`) linked only by `case_id`.
  - All research export queries, AI context builders, and agent prompts MUST NEVER read from `patient_pii`.
- **Mandatory Pre-Send De-identification Shield**:
  - Before any text or structured case summary is sent to an external cloud LLM (Kimi / DeepSeek / custom remote URL), a deterministic local regex + dictionary scrubber removes/replaces any accidentally pasted names (matching `patient_pii` of the case), phone numbers, Chinese national IDs, hospital/admission IDs, and dates of birth with `[已脱敏-XXX]`.
  - Users can inspect the exact de-identified payload before/when sending to cloud models.
  - Local endpoints (`127.0.0.1` / `localhost`, e.g., Local Qwen via Ollama) are clearly badged as **纯本地离线 · 零数据出机** while remote endpoints display **云端模型 · 已启用脱敏护盾**.

---

## 2. Technology Stack & Directory Structure
Project root: `d:\gpt\medcase-local`

```text
d:\gpt\medcase-local\
├── spec.md
├── requirements.txt
├── backend\
│   ├── __init__.py
│   ├── main.py                # FastAPI app factory, routes registration, static SPA serving
│   ├── config.py              # Portable data path resolution (frozen exe vs dev), local token
│   ├── database.py            # SQLite connection, schema init, migrations
│   ├── seed.py                # Realistic de-identified oncology demo dataset + oncology templates
│   ├── deidentify.py          # Deterministic PII scrubbing & safe context serialization
│   ├── llm_client.py          # Unified OpenAI-compatible client (Kimi, DeepSeek, Local Qwen/Ollama, Custom) + SSE streaming + offline rule-based fallback extractor
│   ├── exporter.py            # openpyxl (.xlsx) wide & longitudinal exports + CSV + ZIP backup/restore
│   ├── schemas.py             # Pydantic v2 models
│   └── routers\
│       ├── cases.py           # Cases CRUD, PII isolated update, search/filter, collections, tags
│       ├── events.py          # Treatments/regimens, labs/imaging, clinical notes, attachments
│       ├── templates.py       # Oncology lab panel & indicator templates
│       ├── analytics.py       # Cohort stats (PFS/ORR/DCR summaries, lab trends)
│       ├── export_backup.py   # Research export preview/download, local backup/restore, open folder
│       └── agent.py           # Provider settings, Ollama model discovery, Agent chat (SSE), structured extraction & commit
├── desktop\
│   └── app.py                 # Native Windows desktop launcher (pywebview Edge WebView2 + embedded FastAPI thread + native save dialog / open-folder bridge)
├── frontend\
│   ├── package.json
│   ├── vite.config.ts
│   ├── tsconfig.json
│   ├── index.html
│   └── src\
│       ├── main.tsx
│       ├── App.tsx
│       ├── styles\index.css   # Tailwind CSS + Acrylic glassmorphism utilities & dark/light tokens
│       ├── api\client.ts      # Typed API client + SSE stream consumer
│       ├── types\index.ts     # Shared TypeScript interfaces
│       ├── components\        # Modular UI components (TopBar, Sidebar, CaseList, CaseDetail, TimelineTab, TrendsTab, RegimensTab, NotesTab, AgentDrawer, ExportModal, SettingsModal, CaseEditorModal, QuickEntryModal, etc.)
│       └── utils\
├── tests\
│   ├── test_privacy_and_deidentify.py
│   ├── test_cases_and_events.py
│   ├── test_export_and_backup.py
│   └── test_agent_and_extractor.py
├── scripts\
│   ├── dev.bat                # Dev launcher (backend + frontend)
│   └── build_exe.ps1          # Builds frontend -> bundles into Windows .exe via PyInstaller
└── dist\                      # Built Windows executable output
```

---

## 3. SQLite Database Schema (`backend/database.py`)
Use SQLite with `PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;`.

### 3.1 `collections` (Zotero-like Research Folders)
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `name` TEXT NOT NULL UNIQUE
- `color` TEXT DEFAULT '#0f766e'
- `description` TEXT DEFAULT ''
- `created_at` TEXT NOT NULL

### 3.2 `cases` (De-identified Clinical Core)
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `case_code` TEXT NOT NULL UNIQUE (auto-generated e.g. `ONC-2026-0001`)
- `collection_id` INTEGER REFERENCES `collections(id)` ON DELETE SET NULL
- `starred` INTEGER DEFAULT 0
- `status` TEXT NOT NULL DEFAULT 'in_treatment' (`in_treatment` | `follow_up` | `completed` | `lost_to_followup`)
- `gender` TEXT DEFAULT '' (`男` | `女` | `未知`)
- `age` INTEGER
- `diagnosis` TEXT NOT NULL (e.g., `非小细胞肺癌 (肺腺癌)`)
- `cancer_type` TEXT DEFAULT '' (e.g., `肺癌`, `乳腺癌`, `结直肠癌`, `胃癌`, `肝癌`, `其他`)
- `stage` TEXT DEFAULT '' (e.g., `IIIB期`, `IV期 (T2bN2M1b)`)
- `pathology` TEXT DEFAULT '' (e.g., `低分化腺癌`)
- `biomarkers` TEXT DEFAULT '[]' (JSON array of strings, e.g. `["EGFR 19del", "PD-L1 TPS 60%", "TP53突变"]`)
- `ecog_ps` INTEGER (0-5)
- `diagnosis_date` TEXT DEFAULT '' (YYYY-MM-DD)
- `last_followup_date` TEXT DEFAULT ''
- `tags` TEXT DEFAULT '[]' (JSON array of strings)
- `summary` TEXT DEFAULT '' (clinical overview)
- `created_at` TEXT NOT NULL
- `updated_at` TEXT NOT NULL

### 3.3 `patient_pii` (Strictly Isolated Sensitive Mapping — NEVER exported or sent to AI)
- `case_id` INTEGER PRIMARY KEY REFERENCES `cases(id)` ON DELETE CASCADE
- `patient_name` TEXT DEFAULT ''
- `hospital_no` TEXT DEFAULT ''
- `contact` TEXT DEFAULT ''
- `updated_at` TEXT NOT NULL

### 3.4 `regimens` (Oncology Treatments / Medications)
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `case_id` INTEGER NOT NULL REFERENCES `cases(id)` ON DELETE CASCADE
- `line_of_therapy` TEXT DEFAULT '一线' (`新辅助` | `辅助` | `一线` | `二线` | `三线及以上` | `维持` | `姑息/支持`)
- `category` TEXT DEFAULT '靶向治疗' (`靶向治疗` | `免疫治疗` | `化疗` | `放疗` | `手术` | `内分泌` | `联合方案` | `支持治疗`)
- `regimen_name` TEXT NOT NULL (e.g., `奥希替尼`, `信迪利单抗 + 培美曲塞 + 卡铂`)
- `drugs_json` TEXT DEFAULT '[]' (JSON array: `[{"name": "奥希替尼", "dose": "80mg", "frequency": "qd po"}]`)
- `start_date` TEXT NOT NULL
- `end_date` TEXT DEFAULT '' (empty = currently active)
- `cycles` INTEGER DEFAULT 1
- `best_response` TEXT DEFAULT '' (`CR` | `PR` | `SD` | `PD` | `NE` | `''`)
- `is_active` INTEGER DEFAULT 1
- `stop_reason` TEXT DEFAULT '' (e.g., `疾病进展(PD)`, `不良反应不耐受`, `完成预定疗程`, `经济原因`)
- `adverse_events_json` TEXT DEFAULT '[]' (JSON array: `[{"term": "中性粒细胞减少", "grade": 3, "note": "升白处理后恢复"}]`)
- `notes` TEXT DEFAULT ''
- `created_at` TEXT NOT NULL

### 3.5 `lab_records` (Structured Lab & Tumor Marker Measurements)
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `case_id` INTEGER NOT NULL REFERENCES `cases(id)` ON DELETE CASCADE
- `measured_date` TEXT NOT NULL (YYYY-MM-DD)
- `panel_name` TEXT DEFAULT '肿瘤标志物' (e.g. `肿瘤标志物`, `血常规`, `肝肾功`, `免疫相关监测`, `影像评估`, `自定义`)
- `indicator_name` TEXT NOT NULL (e.g. `CEA`, `CYFRA21-1`, `WBC`, `ANC`, `ALT`, `Cr`, `靶病灶总径`)
- `value_num` REAL (nullable if text-only result)
- `value_text` TEXT DEFAULT '' (for qualitative or imaging summaries)
- `unit` TEXT DEFAULT ''
- `ref_low` REAL
- `ref_high` REAL
- `flag` TEXT DEFAULT 'normal' (`high` | `low` | `normal` | `abnormal`)
- `recist` TEXT DEFAULT '' (optional `CR` | `PR` | `SD` | `PD` for imaging records)
- `notes` TEXT DEFAULT ''
- `created_at` TEXT NOT NULL

### 3.6 `clinical_notes` (Timeline Events, Ward Notes & Literature Reflections)
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `case_id` INTEGER NOT NULL REFERENCES `cases(id)` ON DELETE CASCADE
- `note_date` TEXT NOT NULL
- `note_type` TEXT NOT NULL DEFAULT 'progress' (`progress` | `imaging` | `mdt` | `reflection`)
- `title` TEXT NOT NULL
- `content` TEXT NOT NULL (Markdown supported)
- `recist` TEXT DEFAULT ''
- `attachment_path` TEXT DEFAULT '' (relative path inside `data/attachments/` for de-identified image/PDF)
- `created_at` TEXT NOT NULL
- `updated_at` TEXT NOT NULL

### 3.7 `indicator_templates` (Oncology Panel Presets)
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `panel_name` TEXT NOT NULL
- `indicator_name` TEXT NOT NULL
- `unit` TEXT DEFAULT ''
- `ref_low` REAL
- `ref_high` REAL
- `sort_order` INTEGER DEFAULT 0
- `is_builtin` INTEGER DEFAULT 1
- UNIQUE(`panel_name`, `indicator_name`)

Built-in oncology panels seeded automatically:
- **肿瘤标志物**: `CEA` (ng/mL, 0–5), `CYFRA21-1` (ng/mL, 0–3.3), `NSE` (ng/mL, 0–16.3), `SCC` (ng/mL, 0–1.5), `CA125` (U/mL, 0–35), `CA19-9` (U/mL, 0–37), `CA15-3` (U/mL, 0–25), `AFP` (ng/mL, 0–7)
- **血常规 (骨髓抑制监测)**: `WBC` (×10^9/L, 3.5–9.5), `ANC` (×10^9/L, 1.8–6.3), `Hb` (g/L, 115–150), `PLT` (×10^9/L, 125–350)
- **肝肾功**: `ALT` (U/L, 0–40), `AST` (U/L, 0–40), `TBIL` (μmol/L, 0–21), `Cr` (μmol/L, 44–106), `ALB` (g/L, 40–55)
- **免疫治疗监测 (irAE)**: `TSH` (mIU/L, 0.27–4.2), `FT4` (pmol/L, 12–22), `cTnI` (ng/mL, 0–0.04), `CRP` (mg/L, 0–10)
- **影像评估 (RECIST)**: `靶病灶总径` (mm, null–null)

### 3.8 `model_providers` & `agent_messages`
- `model_providers`:
  - `id` TEXT PRIMARY KEY (`local_qwen`, `kimi`, `deepseek`, `custom`)
  - `display_name` TEXT NOT NULL
  - `base_url` TEXT NOT NULL
  - `api_key` TEXT DEFAULT '' (stored locally in SQLite; masked when returned to UI, e.g. `sk-****1234`, updated only if non-empty new key supplied)
  - `model_name` TEXT NOT NULL
  - `is_local` INTEGER DEFAULT 0
  - `is_active` INTEGER DEFAULT 0
  - `temperature` REAL DEFAULT 0.3
  - `extra_json` TEXT DEFAULT '{}'
  - Built-in defaults seeded on first launch:
    1. `local_qwen`: **本地千问 (Ollama / Qwen)**, `base_url="http://127.0.0.1:11434/v1"`, `model_name="qwen2.5:7b"`, `is_local=1`, `is_active=1`
    2. `kimi`: **Kimi (Moonshot AI)**, `base_url="https://api.moonshot.cn/v1"`, `model_name="moonshot-v1-32k"`, `is_local=0`
    3. `deepseek`: **DeepSeek**, `base_url="https://api.deepseek.com/v1"`, `model_name="deepseek-chat"`, `is_local=0`
    4. `custom`: **自定义 OpenAI 兼容模型**, `base_url="http://127.0.0.1:1234/v1"`, `model_name="qwen2.5-14b-instruct"`, `is_local=1`
- `agent_messages`:
  - `id` INTEGER PRIMARY KEY AUTOINCREMENT
  - `session_scope` TEXT NOT NULL (`case:<id>` or `global`)
  - `role` TEXT NOT NULL (`user` | `assistant` | `system`)
  - `content` TEXT NOT NULL
  - `provider_id` TEXT DEFAULT ''
  - `model_name` TEXT DEFAULT ''
  - `deidentified_context_preview` TEXT DEFAULT ''
  - `extracted_payload_json` TEXT DEFAULT '' (optional structured extraction card JSON for 1-click commit)
  - `created_at` TEXT NOT NULL

---

## 4. API Specification (`backend/routers/`)
All endpoints prefixed with `/api`.

### Cases & PII
- `GET /api/cases` — Query params: `q`, `collection_id`, `status`, `cancer_type`, `tag`, `starred`, `sort` (`updated_desc` | `code_asc` | `created_desc`). Returns case cards with active regimen badges, latest RECIST, and masked PII (`name_masked` e.g. `张*` plus `has_pii`; full PII returned only via explicit `include_pii=true` for UI unmasked toggle, NEVER included in export/AI endpoints).
- `POST /api/cases` — Create case + optional `pii` object. Auto-generates `case_code` if omitted.
- `GET /api/cases/{id}` — Full case detail: core fields, isolated `pii`, `regimens`, `lab_records`, `clinical_notes`, computed oncology metrics (e.g. `active_regimens`, `days_since_diagnosis`, `latest_recist`, `available_indicators`).
- `PUT /api/cases/{id}` — Update case core fields and/or isolated `pii`.
- `DELETE /api/cases/{id}` — Delete case (cascades).
- `GET /api/collections` / `POST /api/collections` / `PUT /api/collections/{id}` / `DELETE /api/collections/{id}`

### Clinical Events
- `POST /api/cases/{id}/regimens` / `PUT /api/regimens/{rid}` / `DELETE /api/regimens/{rid}`
- `POST /api/cases/{id}/labs/batch` — Batch insert multiple lab measurements on a given date (auto-calculates `flag` against `ref_low`/`ref_high`).
- `PUT /api/labs/{lid}` / `DELETE /api/labs/{lid}`
- `POST /api/cases/{id}/notes` / `PUT /api/notes/{nid}` / `DELETE /api/notes/{nid}`
- `POST /api/cases/{id}/attachments` — Upload local de-identified image/PDF into `data/attachments/`, returns relative path; `GET /api/attachments/{filename}` serves it safely (path-traversal protected).
- `GET /api/templates` / `POST /api/templates` / `DELETE /api/templates/{tid}`

### Research Export & Local Backup (Strictly De-identified)
- `POST /api/export/preview` — Body: `{ case_ids?, collection_id?, status?, mode: "wide" | "longitudinal", indicators: string[] }`. Returns preview columns & first 20 rows (guaranteed zero PII columns) + summary stats (total cases, ORR/DCR counts if RECIST exists).
- `POST /api/export/download` — Generates `.xlsx` (styled headers, auto column widths, openpyxl) or `.csv` (UTF-8 BOM for Chinese Excel compatibility), saves a copy to `data/exports/`, and streams file download.
- `POST /api/backup/create` — Creates timestamped ZIP in `data/backups/` containing `oncovault.db` and `attachments/` (and streams download).
- `POST /api/backup/restore` — Validates & restores from uploaded backup ZIP safely.
- `POST /api/system/open-folder` — Opens `data/exports/` or `data/backups/` in Windows Explorer (local desktop convenience).

### Multi-Model Agent & De-identification
- `GET /api/agent/providers` — List providers (API keys masked, includes `has_api_key` boolean).
- `PUT /api/agent/providers/{provider_id}` — Update `base_url`, `api_key`, `model_name`, `is_local`, `is_active`, `temperature`.
- `POST /api/agent/providers/{provider_id}/test` — Health check / connection test (and for Ollama, returns discovered local model names from `/api/tags`!).
- `POST /api/agent/deidentify-preview` — Body: `{ text: string, case_id?: int }`. Runs local deterministic de-identification, returns `{ sanitized_text, replacements: [{original_type, placeholder, count}], context_preview }`.
- `POST /api/agent/chat` — Body: `{ session_scope, message, case_id?, cohort_case_ids?, provider_id?, include_context: "none" | "case" | "cohort", stream: true }`.
  - Sanitizes `message`, attaches strictly de-identified case/cohort JSON summary if requested.
  - Streams assistant response via SSE (`text/event-stream`), saves message history to `agent_messages`.
  - If no API key / local model unreachable, returns a friendly actionable error event (never crashes).
- `POST /api/agent/extract` — Body: `{ text: string, case_id?: int, provider_id?: string, use_offline_fallback?: bool }`.
  - Sanitizes text first -> calls active LLM with strict JSON schema prompt to extract `{ regimens: [...], labs: [...], notes: [...] }` -> if LLM is unconfigured/offline, falls back to built-in deterministic regex extractor for common oncology labs (CEA, CA125, CA19-9, CYFRA21-1, NSE, WBC, ANC, Hb, PLT, ALT, AST, Cr, TSH, etc.), RECIST tags (CR/PR/SD/PD), and dates/notes so extraction ALWAYS works even 100% offline!
- `POST /api/cases/{id}/commit-extracted` — Atomically writes user-approved extracted regimens, labs, and notes into the case.
- `GET /api/agent/messages` / `DELETE /api/agent/messages` — Read or clear chat history for a session scope.

---

## 5. UI / UX Design System ("Frosted Clinical Atelier")

### 5.1 Visual Aesthetic: Acrylic Glassmorphism + Tactile Rounded Cards
- **Theme Support**:
  - **极光白亚克力 (Frosted Daylight, Default)**: Luminous soft gradient mesh canvas (`#E8F4F2` mist teal, `#EEF2FF` soft indigo, `#F8FAFC` alabaster) with subtle translucent ambient orbs behind translucent frosted panels.
  - **深空夜班亚克力 (Frosted Night Shift)**: Deep slate-navy mesh (`#090F1D` to `#111C2E`) with frosted dark glass (`rgba(20, 30, 48, 0.72)`) and luminous teal accents for low-light clinical wards.
- **Acrylic Materials**:
  - Sidebar & Agent Panel: `backdrop-blur-2xl`, translucent surface (`bg-white/62` light / `bg-slate-900/68` dark), crisp specular inner border (`border-white/75` light / `border-white/10` dark), layered soft shadows.
  - Cards: Generous rounded corners (`rounded-[20px]` for cards, `rounded-[24px]` for modals/drawers, `rounded-full` for pills/badges), subtle hover elevation (`hover:-translate-y-0.5`), active tactile press (`active:scale-[0.98]`), smooth transitions (`duration-200 ease-out`).
- **Typography & Data Precision**:
  - Clean CJK-friendly sans stack (`"Microsoft YaHei UI", "PingFang SC", "Inter", system-ui, sans-serif`).
  - `tabular-nums` on all lab values, dates, ages, and case codes.
  - Clear clinical color coding:
    - RECIST badges: `CR` emerald, `PR` teal, `SD` amber, `PD` rose.
    - Lab flags: `↑` coral rose pill, `↓` ice blue pill, normal calm slate/emerald.
    - CTCAE AE badges: G1 sky, G2 amber, G3 orange, G4 rose.

### 5.2 Core Layout & Interactive Experience
1. **Top Frosted Header Bar**:
   - App Brand (`OncoVault · 肿瘤病例工作台`) with subtle glass icon badge.
   - Global Search pill (`Ctrl+K` quick-search modal & instant filter across codes, diagnoses, biomarkers, drugs, notes).
   - **Privacy Shield Toggle (`Ctrl+Shift+P`)**: Eye / Shield icon button. Default ON (masks `patient_name` as `张*` and hides `hospital_no` with frosted blur pill); one click toggles reveal/mask smoothly.
   - Theme toggle (Daylight Acrylic / Night Shift Acrylic).
   - Action pills: `+ 新建病例`, `科研导出`, `AI 助手` (toggles right Agent Dock with active provider dot), `设置与备份`.
2. **Three-Pane Zotero-Inspired Main Workspace + Collapsible Right Agent Dock**:
   - **Left Pane (~230px, collapsible)**:
     - Smart Views: 全部病例、治疗中、随访中、星标重点 (with live counts).
     - Research Collections (Zotero folders with color dots & `+ 新建专题`).
     - Biomarker / Cancer Type quick filter pills (click to filter, click again to clear).
     - Mini Cohort Snapshot card at bottom (e.g., total cases, active count).
   - **Middle Pane (~320px)**:
     - Sort dropdown + Status quick tabs.
     - Scrollable rounded acrylic case cards showing: `case_code`, masked name, gender/age, cancer type + stage badge, biomarker chips, active regimen pill, latest RECIST badge, updated date, star toggle.
   - **Right Pane (Flexible Main Reading Area)**:
     - **Case Summary Hero Card**: Case code, masked/unmasked PII strip, cancer type + stage + ECOG PS + biomarkers chips, **Current Active Regimen Banner**, quick action pills (`+ 记方案/用药`, `+ 录检验指标`, `+ 写病程/心得`, `AI 脱敏录入`, `编辑病例`).
     - **Animated Pill Tab Bar (4 Tabs)**:
       1. **诊疗时间轴 (Timeline)**: Unified chronological story combining regimen starts/changes, grouped lab panels (highlighting abnormal `↑/↓` markers), imaging RECIST cards, and markdown clinical notes. Filter chips (`全部` / `用药` / `检验` / `影像与病程`).
       2. **指标趋势图 (Trends)**: Interactive Recharts multi-series line chart! Users pick tumor markers / blood routine indicators via interactive pills (e.g., `CEA`, `CYFRA21-1`, `WBC`, `ANC`), normal reference band shaded in translucent teal, abnormal points highlighted, hover tooltip shows exact date, value, unit, flag, and notes.
       3. **用药与疗效 (Regimens)**: Structured oncology therapy timeline cards by line of therapy (`一线`, `二线`...), showing drugs/doses, duration, cycles, RECIST best response badge, CTCAE adverse event tags, stop reason, and quick edit/stop buttons.
       4. **临床心得 (Notes & Literature)**: Split/list Markdown notes for treatment reflections, MDT decisions, and paper ideas, plus de-identified attachment image lightbox preview.
   - **Right Collapsible Acrylic Agent Dock (~380px)**:
     - **Provider Bar**: Instant dropdown/pills switching between **本地千问 (Ollama)**, **Kimi**, **DeepSeek**, **自定义** + color-coded security badge (`纯本地离线` green vs `脱敏护盾已启用` amber).
     - **Context Scope Selector**: Toggle `仅聊天` / `挂载当前病例(已脱敏)` / `挂载当前筛选队列(已脱敏)` + button `预览脱敏内容` that opens an inline transparent viewer showing the exact sanitized text.
     - **Two Sub-Modes**:
       - **Agent 对话**：Streaming markdown responses, oncology quick-prompt chips ("梳理各线治疗与疗效", "分析肿瘤标志物与用药相关性", "总结不良反应(irAE/骨髓抑制)", "起草 Case Report 病例摘要"), clear history button.
       - **碎片文本智能入库**：Paste messy ward notes or lab text -> click `脱敏并提取` -> displays **Side-by-Side De-identification Diff** + **Editable Structured Preview Cards** (regimens / labs / notes) -> `确认写入当前病例` saves atomically and refreshes the UI immediately!
3. **Interactive Modals**:
   - **科研导出模态框**：Select scope (current filter / collection / selected cases), mode (`宽表: 每患者一行` vs `纵向表: 按时间展开`), pick indicators, live preview table with green **"已验证：0 隐私字段"** badge, export `.xlsx` or `.csv`, plus `打开导出目录` button.
   - **模型与系统设置模态框**：Configure **Kimi**, **DeepSeek**, **本地千问 (Ollama)**, **自定义** (Base URL, API Key, Model Name, Temperature), `测试连接 / 自动探测 Ollama 本地模型` button, manage custom oncology lab templates, and 1-click Local ZIP Backup & Restore.

---

## 6. Seed Demo Dataset (`backend/seed.py`)
Only seeded when the database has 0 cases (first launch), with clearly marked fictional demo oncology cases (`ONC-2026-0001` to `ONC-2026-0004`) so the doctor immediately sees the rich timeline, tumor marker trend charts, RECIST badges, regimens, and research export in action:
1. `ONC-2026-0001`: 肺腺癌 IV期 (`EGFR 19del`, `TP53`), 一线奥希替尼 PR -> 进展后二线联合方案, 连续 6 次 CEA / CYFRA21-1 / WBC / ANC 数据（趋势曲线非常清晰！）, 含皮疹 G1、白细胞减少 G2。
2. `ONC-2026-0002`: 肺鳞癌 IIIB期 (`PD-L1 TPS 65%`), 信迪利单抗 + 白蛋白紫杉醇 + 卡铂, 疗效 PR, 监测 TSH / FT4 / cTnI（轻度亚临床甲减 G1 免疫相关不良反应）。
3. `ONC-2026-0003`: 乳腺癌 IV期 (`HER2 3+`, `HR-`), 曲妥珠单抗 + 帕妥珠单抗 + 多西他赛, CA15-3 / CEA 显著下降趋势, 疗效 CR/PR。
4. `ONC-2026-0004`: 结直肠癌 IV期 (`KRAS G12D`, `MSS`), FOLFOX + 贝伐珠单抗, CEA / CA19-9 动态随访。

---

## 7. Windows Desktop `.exe` Packaging (`desktop/app.py` & `scripts/build_exe.ps1`)
- Launch embedded FastAPI/uvicorn server in a background thread on `127.0.0.1` using a dynamically allocated free port and per-launch auth header/cookie or localhost origin check.
- Primary native desktop window: **`pywebview`** using Windows Edge WebView2 (`gui='edgechromium'`), 1380×860 initial size, min 1080×700, title `OncoVault — 肿瘤临床病例与科研工作台`.
- Expose a tiny `pywebview` JS API bridge (`window.pywebview.api`) for native Windows Save-As dialog (if desired) and opening the local `data/exports` folder cleanly.
- Package via **PyInstaller** (`scripts/build_exe.ps1`) into `dist\OncoVault\OncoVault.exe` (fast instant startup, portable `OncoVault` folder that bundles the entire backend + built `frontend/dist` assets, storing user data in `./data` beside `OncoVault.exe`).
- Also provide a clean fallback check: if Edge WebView2 runtime is missing on an older PC, fall back cleanly to opening the default browser rather than crashing silently.

---

## 8. Acceptance & Verification Criteria
1. **Backend Automated Tests (`pytest`)**:
   - All PII isolation invariants verified: export endpoints, AI preview, and AI chat context builders NEVER leak `patient_name`, `hospital_no`, or `contact`.
   - De-identification scrubber strips phone numbers, 18-digit IDs, hospital IDs, and case PII names accurately.
   - Full CRUD for cases, regimens, batch labs (auto `↑/↓/normal` flags), notes, collections, templates.
   - Excel (`.xlsx`) and CSV export produce valid readable files with zero PII columns.
   - Offline rule-based clinical extractor accurately extracts oncology labs & RECIST from raw Chinese clinical text.
   - Backup ZIP creation & integrity verified.
2. **Frontend Build & Typecheck**:
   - `npm run build` succeeds with zero TypeScript / Vite errors.
   - Visual & interactive layout includes Daylight/Night Acrylic themes, Zotero 3-pane workspace, interactive Recharts trend curves, Privacy Shield toggle, Research Export preview modal, and Multi-model Agent Chat Dock (Kimi / DeepSeek / Local Qwen / Custom).
3. **Windows `.exe` Build & Smoke Test**:
   - `scripts/build_exe.ps1` produces `dist\OncoVault\OncoVault.exe`.
   - Running the built executable starts the embedded server, serves the built frontend SPA, and passes HTTP health & API smoke checks cleanly without missing-module or static-asset errors.
