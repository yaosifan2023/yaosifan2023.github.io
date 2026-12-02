import ctypes
from ctypes import wintypes
import json
from contextlib import closing
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit, urlunsplit
from urllib.request import Request, build_opener
from uuid import uuid4

from fastapi import HTTPException

import conversations
from zhipu import NoRedirect


class DataBlob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.c_void_p)]


def dpapi(data, *, decrypt=False):
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    transform = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    transform.argtypes = [
        ctypes.POINTER(DataBlob), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
        ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(DataBlob),
    ]
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    buffer = ctypes.create_string_buffer(data)
    source = DataBlob(len(data), ctypes.addressof(buffer))
    result = DataBlob()
    if not transform(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise HTTPException(500, "无法使用当前 Windows 用户加密或读取模型密钥。")
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        kernel.LocalFree(result.data)


def initialize():
    with closing(conversations.connect()) as db, db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS model_providers ("
            "id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, "
            "base_url TEXT NOT NULL, key_ciphertext BLOB NOT NULL, models TEXT NOT NULL)"
        )


def normalize_base_url(value):
    try:
        parts = urlsplit(value.strip())
        port = parts.port
        host = parts.hostname
    except ValueError:
        raise HTTPException(422, "请输入有效的 API 基础地址。") from None
    loopback = host in {"127.0.0.1", "localhost", "::1"}
    if not host or parts.scheme not in {"https", "http"} or parts.username is not None or parts.password is not None:
        raise HTTPException(422, "API 地址须以 https:// 开头，本机服务可使用 http://。")
    if (parts.scheme == "http" and not loopback) or port == 0 or parts.query or parts.fragment:
        raise HTTPException(422, "请填写 HTTPS 基础地址，本机 HTTP 可用，地址中无需参数或片段。")
    if any(char.isspace() or ord(char) < 32 for char in value.strip()) or "\\" in value:
        raise HTTPException(422, "API 地址包含无效字符。")
    path = parts.path.rstrip("/")
    for suffix in ("/chat/completions", "/models"):
        if path.endswith(suffix):
            path = path[:-len(suffix)]
            break
    return urlunsplit((parts.scheme, parts.netloc, path or ("" if host == "api.deepseek.com" else "/v1"), "", ""))


def fetch_catalog(url, key):
    request = Request(url, headers={"Authorization": "Bearer " + key, "Accept": "application/json"})
    try:
        with build_opener(NoRedirect()).open(request, timeout=15) as response:
            return json.loads(response.read(4 * 1024 * 1024 + 1))
    except HTTPError as error:
        code = error.code
        error.close()
        details = {
            401: "密钥验证失败，请核对 API Key。",
            403: "该密钥没有读取模型列表的权限。",
            404: "找不到模型列表，请检查 API 地址和所在地域。",
            429: "服务当前限流，请稍后重试。",
        }
        raise HTTPException(502, details.get(code, f"模型列表请求失败（HTTP {code}）。")) from None
    except (URLError, TimeoutError, OSError):
        raise HTTPException(504, "无法连接模型服务，请检查 API 地址和网络。") from None
    except ValueError:
        raise HTTPException(502, "服务返回的模型列表格式有误。") from None


def aliyun_catalog(base_url, key):
    parts = urlsplit(base_url)
    endpoint = urlunsplit((parts.scheme, parts.netloc, "/api/v1/models", "", ""))
    entries = []
    for page in range(1, 21):
        payload = fetch_catalog(f"{endpoint}?page_no={page}&page_size=100&capabilities=TG", key)
        if not payload.get("success"):
            raise HTTPException(502, "百炼未能返回模型列表，请核对业务空间、地域与 API Key。")
        result = payload["output"]
        batch = result["models"]
        entries.extend(batch)
        if not batch or len(entries) >= result["total"]:
            break
    return entries, "model"


def discover_models(base_url, key):
    try:
        parts = urlsplit(base_url)
        host = parts.hostname
        aliyun_host = host.endswith(".maas.aliyuncs.com") or host in {
            "dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com", "dashscope-us.aliyuncs.com",
        }
        if aliyun_host and parts.path == "/compatible-mode/v1":
            entries, id_field = aliyun_catalog(base_url, key)
        else:
            entries = fetch_catalog(base_url + "/models", key)["data"]
            id_field = "id"
        if not isinstance(entries, list):
            raise ValueError()
        models = list(dict.fromkeys(
            item[id_field] for item in entries if isinstance(item, dict)
            and isinstance(item.get(id_field), str) and 0 < len(item[id_field]) <= 300
            and item[id_field].strip() and all(char.isprintable() for char in item[id_field])
        ))
    except (ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(502, "服务返回的模型列表格式有误。") from None
    if not models:
        raise HTTPException(422, "验证成功，但该服务没有返回可选模型。")
    return models


def options_for(provider_id, name, models):
    return [
        {"id": f"custom:{provider_id}:{model}", "name": model, "provider": name}
        for model in models
    ]


def model_options():
    with closing(conversations.connect()) as db:
        rows = db.execute("SELECT id, name, models FROM model_providers ORDER BY rowid").fetchall()
    return [option for row in rows for option in options_for(row["id"], row["name"], json.loads(row["models"]))]


def register(name, base_url, key, chosen=None):
    base_url = normalize_base_url(base_url)
    available = discover_models(base_url, key)
    models = available if chosen is None else list(dict.fromkeys(chosen))
    if not models or any(model not in available for model in models):
        raise HTTPException(422, "请选择服务返回的模型。")
    encrypted = dpapi(key.encode())
    with closing(conversations.connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        current = db.execute(
            "SELECT id, name, base_url, models, key_ciphertext FROM model_providers WHERE name = ?", (name,)
        ).fetchone()
        if current:
            if current["base_url"] != base_url or dpapi(current["key_ciphertext"], decrypt=True).decode() != key:
                raise HTTPException(409, "该名称已用于另一套服务配置，请换一个名称。")
            provider_id = current["id"]
            name = current["name"]
            merged = list(dict.fromkeys(json.loads(current["models"]) + models))
            db.execute("UPDATE model_providers SET models = ? WHERE id = ?", (json.dumps(merged), provider_id))
        else:
            provider_id = uuid4().hex
            db.execute(
                "INSERT INTO model_providers (id, name, base_url, key_ciphertext, models) VALUES (?, ?, ?, ?, ?)",
                (provider_id, name, base_url, encrypted, json.dumps(models)),
            )
    return {"name": name, "model_options": options_for(provider_id, name, models)}


def selection_parts(selection):
    prefix, separator, remainder = selection.partition(":")
    provider_id, model_separator, model = remainder.partition(":")
    if prefix != "custom" or not separator or not model_separator or len(provider_id) != 32 or not model:
        return None
    return provider_id, model


def remove(selection):
    parts = selection_parts(selection)
    if parts is None:
        raise HTTPException(404, "只能删除已添加的自定义模型。")
    provider_id, model = parts
    with closing(conversations.connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT models FROM model_providers WHERE id = ?", (provider_id,)).fetchone()
        models = json.loads(row["models"]) if row else []
        if model not in models:
            raise HTTPException(404, "找不到要删除的模型。")
        models.remove(model)
        if models:
            db.execute("UPDATE model_providers SET models = ? WHERE id = ?", (json.dumps(models), provider_id))
        else:
            db.execute("DELETE FROM model_providers WHERE id = ?", (provider_id,))


def resolve(selection):
    parts = selection_parts(selection)
    if parts is None:
        return None
    provider_id, model = parts
    with closing(conversations.connect()) as db:
        row = db.execute("SELECT base_url, key_ciphertext, models FROM model_providers WHERE id = ?", (provider_id,)).fetchone()
    if row is None or model not in json.loads(row["models"]):
        return None
    return model, row["base_url"] + "/chat/completions", dpapi(row["key_ciphertext"], decrypt=True).decode()

