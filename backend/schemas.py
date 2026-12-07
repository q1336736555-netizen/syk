"""Validated clinical API inputs. Patch bodies distinguish missing fields from null."""

from copy import deepcopy
from datetime import date
from typing import Annotated, Literal

from pydantic import (
    AfterValidator, AliasChoices, BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints,
    create_model, model_validator,
)

from .attachments import valid_attachment_name


class Input(BaseModel):
    model_config = ConfigDict(
        extra="forbid", populate_by_name=True, str_strip_whitespace=True, allow_inf_nan=False
    )


Text = Annotated[str, StringConstraints(min_length=1)]
RecordId = Annotated[int, Field(gt=0, le=2**63 - 1)]
Status = Literal["in_treatment", "follow_up", "completed", "lost_to_followup"]
Response = Literal["", "CR", "PR", "SD", "PD"]


def not_boolean(value):
    if isinstance(value, bool):
        raise ValueError("Expected a numeric measurement")
    return value


Measurement = Annotated[float, BeforeValidator(not_boolean)]


def iso_date(value: str) -> str:
    if date.fromisoformat(value).isoformat() != value:
        raise ValueError("Use YYYY-MM-DD")
    return value


DateString = Annotated[str, AfterValidator(iso_date)]
OptionalDate = DateString | Literal[""]


class PII(Input):
    patient_name: str = ""
    hospital_no: str = ""
    contact: str = ""
    id_last4: str = Field(default="", pattern=r"^(?:\d{3}[\dXx])?$")


class CaseCreate(Input):
    case_code: Text | None = None
    collection_id: RecordId | None = None
    starred: bool = False
    status: Status = "in_treatment"
    gender: Literal["", "男", "女", "未知"] = ""
    age: int | None = Field(None, ge=0, le=130)
    diagnosis: Text
    cancer_type: str = ""
    stage: str = ""
    pathology: str = ""
    biomarkers: list[Text] = Field(default_factory=list)
    ecog_ps: int | None = Field(None, ge=0, le=5)
    diagnosis_date: OptionalDate = ""
    last_followup_date: OptionalDate = ""
    tags: list[Text] = Field(default_factory=list)
    summary: str = ""
    pii: PII | None = None


class CollectionCreate(Input):
    name: Text
    color: str = Field("#0f766e", pattern=r"^#[\da-fA-F]{6}$")
    description: str = ""


class Drug(Input):
    name: Text
    dose: str = ""
    frequency: str = ""


class AdverseEvent(Input):
    term: Text
    grade: int | None = Field(None, ge=1, le=5)
    note: str = ""


class RegimenCreate(Input):
    line_of_therapy: Literal["新辅助", "辅助", "一线", "二线", "三线及以上", "维持", "姑息/支持"] = "一线"
    category: Literal["靶向治疗", "免疫治疗", "化疗", "放疗", "手术", "内分泌", "联合方案", "支持治疗"] = "靶向治疗"
    regimen_name: Text
    drugs_json: list[Drug] = Field(default_factory=list, validation_alias=AliasChoices("drugs_json", "drugs"))
    start_date: DateString
    end_date: OptionalDate = ""
    cycles: int = Field(1, ge=0, le=2**63 - 1)
    best_response: Response | Literal["NE"] = ""
    is_active: bool = True
    stop_reason: str = ""
    adverse_events_json: list[AdverseEvent] = Field(
        default_factory=list, validation_alias=AliasChoices("adverse_events_json", "adverse_events")
    )
    notes: str = ""

    @model_validator(mode="after")
    def check_dates(self):
        if self.end_date and self.end_date < self.start_date:
            raise ValueError("end_date precedes start_date")
        if self.end_date:
            self.is_active = False
        return self


class ReferenceRange(Input):
    ref_low: Measurement | None = None
    ref_high: Measurement | None = None

    @model_validator(mode="after")
    def ordered_range(self):
        if self.ref_low is not None and self.ref_high is not None and self.ref_low > self.ref_high:
            raise ValueError("ref_low exceeds ref_high")
        return self


class LabCreate(ReferenceRange):
    measured_date: DateString
    panel_name: Text = "肿瘤标志物"
    indicator_name: Text
    value_num: Measurement | None = None
    value_text: str = ""
    unit: str = ""
    flag: Literal["normal", "high", "low", "abnormal"] = "normal"
    recist: Response = ""
    notes: str = ""

    @model_validator(mode="after")
    def has_result(self):
        if self.value_num is None and not self.value_text and not self.recist:
            raise ValueError("A numeric, text or RECIST result is required")
        return self


class LabBatch(Input):
    measured_date: DateString
    panel_name: Text | None = None
    labs: list[LabCreate] = Field(
        min_length=1, validation_alias=AliasChoices("labs", "records", "items")
    )

    @model_validator(mode="before")
    @classmethod
    def apply_shared_fields(cls, data):
        if not isinstance(data, dict):
            return data
        key = next((k for k in ("labs", "records", "items") if k in data), None)
        if key is None or not isinstance(data[key], list):
            return data
        shared = {k: data[k] for k in ("measured_date", "panel_name") if data.get(k)}
        rows = []
        for row in data[key]:
            if isinstance(row, dict):
                if "measured_date" in row and row["measured_date"] != data.get("measured_date"):
                    raise ValueError("All batch records must use the batch date")
                row = {**shared, **row}
            rows.append(row)
        return {**data, key: rows}


class NoteCreate(Input):
    note_date: DateString
    note_type: Literal["progress", "imaging", "mdt", "reflection"] = "progress"
    title: Text
    content: Text
    recist: Response = ""
    attachment_path: str = ""

    @model_validator(mode="after")
    def check_attachment(self):
        if self.attachment_path and not valid_attachment_name(self.attachment_path):
            raise ValueError("Invalid attachment filename")
        return self


class TemplateCreate(ReferenceRange):
    panel_name: Text
    indicator_name: Text
    unit: str = ""
    sort_order: int = Field(0, ge=0, le=2**63 - 1)


def patch_model(model):
    """Keep each field's type and constraints while permitting it to be omitted.

    Cross-field validators run on the complete merged record in the update handler.
    """
    fields = {}
    for key, field in model.model_fields.items():
        optional = deepcopy(field)
        optional.default_factory = None
        optional.default = None
        fields[key] = (field.annotation, optional)
    return create_model(model.__name__.replace("Create", "Update"), __base__=Input, **fields)


CaseUpdate = patch_model(CaseCreate)
CollectionUpdate = patch_model(CollectionCreate)
RegimenUpdate = patch_model(RegimenCreate)
LabUpdate = patch_model(LabCreate)
NoteUpdate = patch_model(NoteCreate)
