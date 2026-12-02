import json
import os
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from fastapi import HTTPException

MODEL = "glm-4.7-flash"
MODELS = (MODEL,)
ENDPOINT = "https://open.bigmodel.cn/api/paas/v4/chat/completions"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def generate_reply(prompt, model=MODEL, history=(), skill="", *, connection=None):
    return "".join(reply_chunks(prompt, model, history, skill, stream=False, connection=connection)).strip()


def reply_chunks(prompt, model=MODEL, history=(), skill="", *, stream=True, connection=None):
    if connection:
        model, endpoint, key = connection
    else:
        endpoint = ENDPOINT
        key = os.environ.get("FANBUDDY_ZHIPU_API_KEY")
    if not key:
        yield "任务已记录。当前处于本地演示模式。配置模型后，此处会显示针对任务生成的回复。"
        return

    messages = [
        {"role": "system", "content": "你是一个中文工作助手。直接回答问题或给出工作结果，日常回复省略助手名称和自我介绍。"}
    ]
    if skill:
        messages[0]["content"] += "\n本轮技能指引：" + skill
    for turn in history:
        messages.append({"role": "user", "content": turn["prompt"]})
        messages.append({"role": "assistant", "content": turn["reply"]})
    messages.append({"role": "user", "content": prompt})
    body = {
        "model": model,
        "messages": messages,
        "stream": stream,
    }
    if not connection:
        body.update(thinking={"type": "disabled"}, max_tokens=2048)
    request = Request(
        endpoint,
        data=json.dumps(body).encode("utf-8"),
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        method="POST",
    )

    try:
        with build_opener(NoRedirect()).open(request, timeout=60) as response:
            if stream:
                yield from read_stream(response)
            else:
                reply = json.load(response)["choices"][0]["message"]["content"]
                if not isinstance(reply, str) or not reply.strip():
                    raise ValueError("Empty response")
                yield reply
    except HTTPError as error:
        code = error.code
        if connection:
            error.close()
            compatible_errors = {
                400: "模型服务拒绝了对话请求，请确认该模型支持 Chat Completions。",
                401: "模型服务身份验证失败，请检查密钥。",
                403: "此密钥无权使用所选模型。",
                404: "找不到模型或 Chat Completions 接口。",
                429: "模型服务当前限流，请稍后再试。",
            }
            raise HTTPException(429 if code == 429 else 502, compatible_errors.get(code, f"模型服务出错（HTTP {code}）。")) from None
        with error:
            try:
                provider_code = str(json.load(error)["error"]["code"])
            except (ValueError, KeyError, TypeError):
                provider_code = ""

        rate_limit_messages = {
            "1305": "智谱模型当前访问量过大，请稍后重试（1305）。",
            "1309": "智谱 GLM Coding Plan 套餐已到期（1309）。",
        }
        messages = {
            400: "智谱拒绝了请求，请检查配置的模型是否可用。",
            401: "智谱身份验证失败，请检查 API 密钥。",
            403: "智谱拒绝访问，请检查账户和模型权限。",
            429: rate_limit_messages.get(provider_code, "智谱请求受限，请稍后再试或查看账户配额。"),
        }
        raise HTTPException(429 if code == 429 else 502, messages.get(code, f"智谱服务返回错误（HTTP {code}）。")) from None
    except (URLError, TimeoutError, OSError):
        raise HTTPException(504, "暂时无法连接模型服务，请检查网络后重试。") from None
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        raise HTTPException(502, "模型服务没有返回可显示的回复，请重试。") from None



def read_stream(response):
    for line in response:
        if not line.startswith(b"data:"):
            continue
        data = line[5:].strip()
        if data == b"[DONE]":
            return
        payload = json.loads(data)
        if payload.get("error"):
            raise HTTPException(502, "模型服务中断了回复，请重试。")
        for choice in payload.get("choices", ()):
            if choice.get("finish_reason") in {"sensitive", "network_error"}:
                raise HTTPException(502, "模型服务未能完成回复，请调整输入或稍后重试。")
            text = choice.get("delta", {}).get("content")
            if isinstance(text, str) and text:
                yield text
    raise HTTPException(502, "模型连接提前中断，请重试。")
