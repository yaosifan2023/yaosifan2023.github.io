import os
import json
from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from pydantic import BaseModel, Field, SecretStr, field_validator

import conversations
import model_providers
from skill_catalog import SKILLS, skill_archive
from zhipu import MODEL, MODELS, generate_reply, reply_chunks

ROOT = Path(__file__).resolve().parent

app = FastAPI(title="FanBuddy")
model_providers.initialize()


class ProviderInput(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    base_url: str = Field(min_length=1, max_length=2048)
    api_key: SecretStr
    models: Optional[List[str]] = None

    @field_validator("name", mode="before")
    @classmethod
    def clean_name(cls, value):
        return " ".join(value.split()) if isinstance(value, str) else value


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, error: RequestValidationError):
    if request.url.path in {"/api/providers", "/api/providers/discover"}:
        return JSONResponse({"detail": "请检查服务名称、API 地址和 API Key。"}, status_code=422)
    return await request_validation_exception_handler(request, error)


def clean_provider_key(value):
    key = value.get_secret_value().strip()
    if not 1 <= len(key) <= 4096 or not key.isascii() or any(not 33 <= ord(char) <= 126 for char in key):
        raise HTTPException(422, "请输入有效的 API Key。")
    return key


@app.post("/api/providers/discover")
def discover_provider(config: ProviderInput):
    base = model_providers.normalize_base_url(config.base_url)
    return {"models": model_providers.discover_models(base, clean_provider_key(config.api_key))}


@app.post("/api/providers", status_code=201)
def add_provider(config: ProviderInput):
    return model_providers.register(config.name, config.base_url, clean_provider_key(config.api_key), config.models)


class ModelRemoval(BaseModel):
    model: str = Field(min_length=1, max_length=400)


@app.delete("/api/models", status_code=204)
def remove_model(payload: ModelRemoval):
    model_providers.remove(payload.model)
    return Response(status_code=204)


class Chat(BaseModel):
    prompt: str = Field(min_length=1, max_length=4000)
    model: Optional[str] = Field(default=None, max_length=400)
    skill: Optional[str] = None
    thread_id: Optional[int] = Field(default=None, gt=0)

    @field_validator("skill")
    @classmethod
    def check_skill(cls, value):
        if value is not None and value not in SKILLS:
            raise ValueError("不支持此技能")
        return value

    @field_validator("prompt")
    @classmethod
    def clean_prompt(cls, value):
        if not value.strip():
            raise ValueError("请输入任务内容")
        return value.strip()


class Entry(BaseModel):
    id: int
    prompt: str
    reply: str
    thread_id: int


@app.get("/", include_in_schema=False)
def home():
    return FileResponse(ROOT / "web" / "index.html")


@app.get("/api/config")
def config():
    enabled = bool(os.environ.get("FANBUDDY_ZHIPU_API_KEY"))
    return {
        "provider": "zhipu" if enabled else "demo",
        "model": MODEL if enabled else None,
        "models": MODELS if enabled else [],
        "model_options": [
            {"id": model, "name": model.upper(), "provider": "智谱 · 免费", "built_in": True} for model in (MODELS if enabled else ())
        ] + model_providers.model_options(),
    }


class ConversationTitle(BaseModel):
    title: str = Field(min_length=1, max_length=60)

    @field_validator("title", mode="before")
    @classmethod
    def trim_title(cls, value):
        return " ".join(value.split()) if isinstance(value, str) else value


@app.get("/api/conversations")
def conversation_summaries():
    return conversations.summaries()


@app.patch("/api/history/{thread_id}", response_model=ConversationTitle)
def rename_thread(thread_id: int, update: ConversationTitle):
    conversations.rename_thread(thread_id, update.title)
    return update


@app.get("/api/history", response_model=List[Entry])
def history():
    return conversations.history()


@app.get("/api/history/{thread_id}", response_model=List[Entry])
def thread_history(thread_id: int):
    return conversations.thread_history(thread_id)


@app.delete("/api/history/{thread_id}", status_code=204)
def delete_thread(thread_id: int):
    conversations.delete_thread(thread_id)
    return Response(status_code=204)


@app.get("/api/skills")
def list_skills():
    return [
        {"id": slug, "name": skill.name, "description": skill.description}
        for slug, skill in SKILLS.items()
    ]


@app.get("/api/skills/{slug}/download")
def download_skill(slug: str):
    skill = SKILLS.get(slug)
    if not skill:
        raise HTTPException(404, "未找到技能。")
    return Response(
        skill_archive(slug, skill), media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{slug}.zip"'},
    )


def custom_connection(model):
    if model is None or model in MODELS:
        return None
    connection = model_providers.resolve(model)
    if connection is None:
        raise HTTPException(422, "模型未配置，请重新选择。")
    return connection


def reply_arguments(chat, recent):
    skill = SKILLS[chat.skill].instructions if chat.skill else ""
    return (chat.prompt, chat.model or MODEL, reversed(recent), skill)


@app.post("/api/chat", response_model=Entry, status_code=201)
def create_chat(chat: Chat):
    recent = conversations.recent_turns(chat.thread_id)
    reply = generate_reply(*reply_arguments(chat, recent), connection=custom_connection(chat.model))
    return conversations.save_turn(chat.prompt, reply, chat.thread_id, recent)


def chat_event(event, payload):
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


@app.post("/api/chat/stream")
def stream_chat(chat: Chat):
    connection = custom_connection(chat.model)
    recent = conversations.recent_turns(chat.thread_id)

    def events():
        yield chat_event("meta", {"model": chat.model or MODEL, "thread_id": chat.thread_id})
        parts = []
        try:
            for text in reply_chunks(*reply_arguments(chat, recent), connection=connection):
                parts.append(text)
                yield chat_event("delta", {"text": text})
            reply = "".join(parts).strip()
            if not reply:
                raise HTTPException(502, "模型没有返回可显示的回复，请重试。")
            entry = conversations.save_turn(chat.prompt, reply, chat.thread_id, recent)
            yield chat_event("done", entry)
        except HTTPException as error:
            yield chat_event("error", {"status": error.status_code, "detail": error.detail})

    return StreamingResponse(events(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"})


@app.middleware("http")
async def disable_http_cache(request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    return response

app.mount("/", StaticFiles(directory=ROOT / "web"), name="assets")

