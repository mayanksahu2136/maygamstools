import json
import os
import uuid
from typing import Any, Dict, Optional

import boto3

from config.settings import Settings
from core.exceptions import ForbiddenError, NotFoundError
from storage.s3_storage import read_job_status, write_job_status


class JobService:
    """Dispatches async AI jobs via SQS (preferred) or async Lambda invoke, and tracks status in S3."""

    def __init__(self, settings: Settings):
        self.settings = settings

    def enqueue(
        self,
        task: str,
        payload: Dict[str, Any],
        owner_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        job_id = uuid.uuid4().hex
        write_job_status(
            job_id,
            {
                "status": "queued",
                "task": task,
                "owner_id": owner_id or "anon",
                "progress": 10,
                "message": "Queued for AI processing...",
            },
        )

        message = {"job_id": job_id, "task": task, "owner_id": owner_id or "anon", **payload}
        if self.settings.sqs_queue_url:
            sqs = boto3.client("sqs", region_name=self.settings.region)
            sqs.send_message(
                QueueUrl=self.settings.sqs_queue_url,
                MessageBody=json.dumps(message),
            )
            transport = "sqs"
        elif self.settings.ai_function_name:
            lam = boto3.client("lambda", region_name=self.settings.region)
            lam.invoke(
                FunctionName=self.settings.ai_function_name,
                InvocationType="Event",
                Payload=json.dumps(message).encode("utf-8"),
            )
            transport = "lambda-async"
        else:
            raise RuntimeError("No AI worker transport configured (SQS_QUEUE_URL or AI_FUNCTION_NAME)")

        return {
            "job_id": job_id,
            "status": "queued",
            "task": task,
            "transport": transport,
            "poll_url": f"/api/v1/jobs/{job_id}",
        }

    def get_status(self, job_id: str, owner_id: Optional[str] = None) -> Dict[str, Any]:
        doc = read_job_status(job_id)
        if not doc:
            raise NotFoundError("Job not found or expired")
        if owner_id and doc.get("owner_id") not in (None, "anon", owner_id):
            raise ForbiddenError("You do not have access to this job")
        return doc
