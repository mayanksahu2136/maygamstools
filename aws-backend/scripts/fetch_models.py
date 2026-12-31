"""Helper script to upload locally obtained ONNX model weights into your private S3 bucket.
Keeps the Lambda ECR container image small (under the 500 MB private ECR free tier!).

Usage:
  python aws-backend/scripts/fetch_models.py --bucket <TEMP_BUCKET_NAME> --region ap-south-1 \
    --models-dir ./onnx-models

Expected filenames in --models-dir (place only the models you want to enable):
  - u2netp.onnx              (~4.7 MB, fast background removal)
  - isnet-general-use.onnx   (~176 MB, higher-accuracy background removal)
  - realesrgan-x4plus.onnx   (~69 MB, Real-ESRGAN super-resolution)
  - GFPGANv1.4.onnx          (~341 MB, optional face restoration)

Note: Check combined size against the 5 GB S3 Standard Free Tier and 512 MB Lambda /tmp free tier.
"""
import argparse
import os
import sys

import boto3

KNOWN_MODELS = [
    "u2netp.onnx",
    "isnet-general-use.onnx",
    "realesrgan-x4plus.onnx",
    "GFPGANv1.4.onnx",
]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bucket", required=True)
    parser.add_argument("--region", default="ap-south-1")
    parser.add_argument("--models-dir", required=True)
    parser.add_argument("--prefix", default="models/")
    args = parser.parse_args()

    if not os.path.isdir(args.models_dir):
        print(f"Directory not found: {args.models_dir}", file=sys.stderr)
        sys.exit(1)

    s3 = boto3.client("s3", region_name=args.region)
    uploaded = 0
    for name in KNOWN_MODELS:
        path = os.path.join(args.models_dir, name)
        if os.path.isfile(path):
            size_mb = os.path.getsize(path) / (1024 * 1024)
            key = f"{args.prefix.rstrip('/')}/{name}"
            print(f"Uploading {name} ({size_mb:.1f} MB) -> s3://{args.bucket}/{key}")
            s3.upload_file(path, args.bucket, key)
            uploaded += 1
    if uploaded == 0:
        print("No known .onnx model files found in", args.models_dir)
        sys.exit(1)
    print(f"Done. Uploaded {uploaded} model(s).")


if __name__ == "__main__":
    main()
