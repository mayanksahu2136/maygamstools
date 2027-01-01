"""FastAPI wrapper exposing the exact same /api/v1/* handlers as AWS Lambda for local/container runs."""
import json
import os
import sys

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

_BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from config.settings import get_settings
from lambda_handler import lambda_handler

settings = get_settings()

app = FastAPI(
    title="MayGamsTools Shared API",
    version="1.0.0",
    description="Unified /api/v1 REST API shared across Web, Android, and iOS.",
    docs_url="/docs",
    openapi_url="/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.allowed_origins),
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Accept", "Authorization"],
)


@app.api_route("/{full_path:path}", methods=["GET", "POST", "OPTIONS"])
async def dispatch(full_path: str, request: Request):
    raw_body = await request.body()
    event = {
        "requestContext": {
            "http": {
                "method": request.method,
                "path": f"/{full_path}",
                "sourceIp": request.client.host if request.client else "unknown",
            }
        },
        "headers": dict(request.headers),
        "queryStringParameters": dict(request.query_params),
        "body": raw_body.decode("utf-8") if raw_body else None,
        "isBase64Encoded": False,
    }
    resp = lambda_handler(event, None)
    status = resp["statusCode"]
    if status == 204:
        return JSONResponse(status_code=204, content=None, headers=resp.get("headers", {}))
    content = json.loads(resp["body"]) if resp.get("body") else {}
    return JSONResponse(status_code=status, content=content, headers=resp.get("headers", {}))
