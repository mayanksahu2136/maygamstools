"""Helper script to download open-source ONNX models and upload them to private S3 models/.
Keeps Lambda ECR container images lean (under the 500 MB private ECR free tier).

Usage:
  python infrastructure/aws/scripts/fetch_models.py --download-dir ./onnx-models
  python infrastructure/aws/scripts/fetch_models.py --download-dir ./onnx-models --bucket <TEMP_BUCKET> --region ap-south-1
"""
import argparse
import os
import sys
import urllib.request

MODELS = {
    "u2netp.onnx": "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx",
    "isnet-general-use.onnx": "https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx",
    "realesr-general-x4v3.onnx": "https://huggingface.co/CoderViking/realesr-general-x4v3-onnx/resolve/main/realesr-general-x4v3.onnx",
    "Real-ESRGAN-x4plus.onnx": "https://huggingface.co/qualcomm/Real-ESRGAN-x4plus/resolve/1e64a4ca8e3ba0ffa7d31aa78ac507eea02c4a06/Real-ESRGAN-x4plus.onnx",
    "GFPGANv1.4.onnx": "https://huggingface.co/Neus/GFPGANv1.4/resolve/main/GFPGANv1.4.onnx",
}


def download_all(target_dir: str, selected: list[str]) -> None:
    os.makedirs(target_dir, exist_ok=True)
    for name in selected:
        url = MODELS[name]
        dest = os.path.join(target_dir, name)
        if os.path.isfile(dest) and os.path.getsize(dest) > 100_000:
            print(f"Already present: {name} ({os.path.getsize(dest)/(1024*1024):.1f} MB)")
            continue
        print(f"Downloading {name} from {url} ...")
        req = urllib.request.Request(url, headers={"User-Agent": "maygamstools-model-fetcher"})
        with urllib.request.urlopen(req, timeout=300) as resp, open(dest, "wb") as out:
            while True:
                chunk = resp.read(1024 * 1024)
                if not chunk:
                    break
                out.write(chunk)
        print(f"Saved {name}: {os.path.getsize(dest)/(1024*1024):.1f} MB")


def upload_all(target_dir: str, bucket: str, region: str, prefix: str, selected: list[str]) -> None:
    import boto3

    s3 = boto3.client("s3", region_name=region)
    for name in selected:
        path = os.path.join(target_dir, name)
        if not os.path.isfile(path):
            print(f"Missing {path}, skipping", file=sys.stderr)
            continue
        key = f"{prefix.rstrip('/')}/{name}"
        print(f"Uploading {name} -> s3://{bucket}/{key}")
        s3.upload_file(path, bucket, key)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--download-dir", required=True)
    parser.add_argument("--models", nargs="*", default=list(MODELS.keys()), choices=list(MODELS.keys()))
    parser.add_argument("--bucket", default="")
    parser.add_argument("--region", default="ap-south-1")
    parser.add_argument("--prefix", default="models/")
    args = parser.parse_args()

    download_all(args.download_dir, args.models)
    if args.bucket:
        upload_all(args.download_dir, args.bucket, args.region, args.prefix, args.models)


if __name__ == "__main__":
    main()
