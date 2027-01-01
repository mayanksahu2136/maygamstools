# AWS Architecture & Cost Analysis (`ap-south-1`)

**Verified Date:** `2027-01-01`
**AWS Account:** `787218877923` (`FREE` / `ACTIVE` Free Account Plan)
**Promotional Credits:** `$100.00 USD` remaining (expires `2027-06-30T08:57:27Z`)
**Account Quotas Observed:** Lambda concurrent executions `L-B99A9384 = 10`, Lambda storage `L-2ACBD22F = 300 GB`
**Existing Paid Infrastructure:** Zero EC2, NAT Gateway, RDS, ALB, WAF, ECR, SQS, or DynamoDB resources exist.

> **Disclaimer:** Cost figures below are deterministic planning estimates computed from published Free Tier quotas and standard `ap-south-1` rates (`$0.0000133334/GB-sec` ARM64 Lambda, `$0.20/1M` Lambda req, `$0.10/GB-mo` ECR beyond 500 MB 12-mo free tier, `$0.025/GB-mo` S3 Standard). Confirm live SKUs with the AWS Price List API / Pricing Calculator before scaling beyond Free Tier.

---

## Stack 1 — Core Shared Backend (`infrastructure/aws/sam/template.yaml`)

**Separated from AI stack. Uses ZIP Lambda (zero ECR cost). `EnableAiContainer=false`.**

| Service | Resource / Sizing | Free Tier Allowance | Monthly Estimate (10k req, 1.5s avg, 1 GB RAM) |
|---------|-------------------|---------------------|-----------------------------------------------|
| **AWS Amplify Hosting** | `$0` Basic Plan (`apps/web`) | `5 vCPU-hrs/mo`, `1M CDN req/mo`, `100 GB/mo` transfer (overage disabled) | **$0.00** |
| **API Gateway HTTP API** | `$default` stage (`10 req/s`, `20` burst) | `1,000,000 calls/mo` Always Free | **$0.00** |
| **AWS Lambda (Core)** | Python 3.11 `arm64` ZIP, `1024 MB`, `29 s` timeout | `1M req/mo` + `400,000 GB-sec/mo` Always Free | **$0.00** (`15,000 GB-sec` used) |
| **Amazon S3 (Temp)** | Private bucket, 1-day lifecycle (`uploads/`, `outputs/`, `jobs/`) | `5 GB`, `20k GET`, `2k PUT/mo` (12 mo) | **$0.00** (under 5 GB) |
| **CloudWatch Logs** | 7-day retention | `5 GB/mo` Always Free | **$0.00** |
| **Private ECR** | **Not created** | N/A | **$0.00** |
| **Total Core Stack** | | | **$0.00 / mo** (within Free Tier) |

---

## Stack 2 — Optional AI Worker Stack (`infrastructure/aws/sam/ai-template.yaml`)

**NOT DEPLOYED. Requires separate explicit approval.**

| Service | Resource / Sizing | Free Tier Allowance | Monthly Estimate |
|---------|-------------------|---------------------|------------------|
| **Amazon SQS + DLQ** | Standard queue + DLQ | `1,000,000 req/mo` Always Free | **$0.00** |
| **Private ECR** | 1-image lifecycle policy (~`1.2 GB` image) | `500 MB/mo` (12 mo), then `$0.10/GB-mo` | **`$0.07/mo`** (mo 1–12), **`$0.12/mo`** (after mo 12) |
| **S3 ONNX Model Weights** | `models/` prefix (`588.7 MB` = `0.575 GB`) | Within 5 GB (12 mo) | **$0.00** (12 mo), **`$0.0144/mo`** alone after mo 12 (`$0.0193/mo` incl. 200 MB temp) |
| **AI Lambda Container** | Python 3.11 `arm64`, `3008 MB` (`2.9375 GB`), `300 s`, free `512 MB` `/tmp` | Shares `400,000 GB-sec/mo` Always Free | See scenarios below |
| **CloudWatch Logs** | 7-day retention | Shares `5 GB/mo` Always Free | **$0.00** |

### Deterministic AI Compute Scenarios (Core + AI Lambda Combined)

Assumptions: Core = `10,000 req × 1.5s × 1.0 GB = 15,000 GB-sec`. AI = `3008 MB` (`2.9375 GB`).

| Monthly AI Volume | AI Avg Duration | Total GB-sec (Core + AI) | Always Free Remaining | Lambda Overage Estimate | ECR + S3 (after 12 mo) |
|-------------------|-----------------|--------------------------|-----------------------|-------------------------|------------------------|
| **200 jobs** | 15 s | `23,812.5` (`15,000 + 8,812.5`) | `376,187.5 GB-sec` | **$0.00** | `~$0.14/mo` |
| **2,000 jobs** | 15 s | `103,125` (`15,000 + 88,125`) | `296,875 GB-sec` | **$0.00** | `~$0.14/mo` |
| **10,000 jobs** | 20 s | `602,500` (`15,000 + 587,500`) | `0` (`202,500` over) | **$2.70/mo** | `~$0.14/mo` |

*(Wait: actual measured inference latency from the native ARM64 GitHub Actions `ai-onnx-inference-test` job should replace the illustrative `15s`/`20s` averages before approving Stack 2!)*

---

## Model Weight Sizes vs Free `/tmp` (`512 MB`)

- `u2netp.onnx`: `4.7 MB`
- `isnet-general-use.onnx`: `176.0 MB`
- `Real-ESRGAN-x4plus.onnx`: `67.0 MB`
- `GFPGANv1.4.onnx`: `341.0 MB`
- **All 4 combined:** `588.7 MB` (**exceeds** free `512 MB` `/tmp` if cached simultaneously!)
- **Subset (`u2netp` + `Real-ESRGAN-x4plus` + `GFPGANv1.4`):** `412.7 MB` (fits inside free `512 MB` `/tmp`).
- **Mitigation:** Models stay in private S3 `models/` (not baked into Docker image). `ai_worker.py` downloads per-task models into `/tmp` and evicts older cached `.onnx` files before exceeding the free `512 MB` limit, avoiding paid ephemeral storage (`$0.0000000309/GB-sec`).

---

## Why NOT Amazon Bedrock or GPU EC2 / ECS

- **`amazon.nova-canvas-v1:0`** reached EOL on `2026-09-30`.
- **Stability AI Remove Background / Upscale** are not natively hosted in `ap-south-1` (cross-region US) and cost `$0.07` (Remove BG), `$0.03` (Fast Upscale), `$0.40` (Conservative), `$0.60` (Creative) **per image**.
- **GPU EC2 (`g4dn.xlarge` etc.) / NAT Gateway / ALB / RDS** incur continuous hourly charges and are explicitly excluded to stay safely on the AWS Free Plan.
- **Data transfer:** S3 → same-region `ap-south-1` Lambda is `$0`. Presigned downloads to internet use AWS Free Tier outbound transfer (`100 GB/mo` across services). Keep response payloads reasonable (PNG/WebP compression).
