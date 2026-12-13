#!/usr/bin/env python3
"""Atenas local full-PDF OCR worker supporting PaddleOCR and Marker.

Emits newline-delimited JSON status events on stdout:
  {"type": "progress", "page": 1, "total": 10, "message": "..."}
  {"type": "done", "pages_completed": 10, "markdown_path": "..."}
  {"type": "error", "message": "..."}
"""

import argparse
import importlib.util
import json
import os
import re
import struct
import subprocess
import sys
from pathlib import Path


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def read_png_size(png_path: Path) -> tuple[int, int]:
    with open(png_path, "rb") as f:
        header = f.read(24)
    if len(header) >= 24 and header[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = struct.unpack(">II", header[16:24])
        return max(1, w), max(1, h)
    from PIL import Image  # fallback if non-PNG

    with Image.open(png_path) as im:
        return max(1, im.width), max(1, im.height)


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def normalize_poly(poly, width: int, height: int) -> list[float]:
    xs = [float(pt[0]) for pt in poly]
    ys = [float(pt[1]) for pt in poly]
    x1 = max(0.0, min(1.0, min(xs) / width))
    y1 = max(0.0, min(1.0, min(ys) / height))
    x2 = max(0.0, min(1.0, max(xs) / width))
    y2 = max(0.0, min(1.0, max(ys) / height))
    return [round(x1, 5), round(y1, 5), round(x2, 5), round(y2, 5)]


def cmd_check(_args: argparse.Namespace) -> int:
    paddle_ok = importlib.util.find_spec("paddleocr") is not None
    marker_ok = importlib.util.find_spec("marker") is not None
    info = {
        "python_version": sys.version.split()[0],
        "python_executable": sys.executable,
        "paddleocr": paddle_ok,
        "marker": marker_ok,
    }
    sys.stdout.write(json.dumps(info) + "\n")
    sys.stdout.flush()
    return 0


def init_paddleocr(lang: str, use_gpu: bool):
    from paddleocr import PaddleOCR

    try:
        # PaddleOCR 2.x signature
        return PaddleOCR(use_angle_cls=True, lang=lang, use_gpu=use_gpu, show_log=False)
    except TypeError:
        # PaddleOCR 3.x signature
        device = "gpu" if use_gpu else "cpu"
        return PaddleOCR(use_textline_orientation=True, lang=lang, device=device)


def extract_paddle_spans(result, width: int, height: int) -> list[dict]:
    spans: list[dict] = []
    if not result:
        return spans

    # PaddleOCR 2.x returns [[ [poly, (text, conf)], ... ]]
    # PaddleOCR 3.x predict() returns list of dicts with rec_texts / rec_polys
    first = result[0] if isinstance(result, list) and len(result) > 0 else None
    if isinstance(first, dict):
        texts = first.get("rec_texts") or []
        polys = first.get("rec_polys") or first.get("dt_polys") or []
        for poly, txt in zip(polys, texts):
            s = str(txt).strip()
            if s:
                spans.append({"text": s, "rect": normalize_poly(poly, width, height)})
        return spans

    lines = first if isinstance(first, list) else result
    if not isinstance(lines, list):
        return spans
    for item in lines:
        if not isinstance(item, (list, tuple)) or len(item) < 2:
            continue
        poly, rec = item[0], item[1]
        txt = rec[0] if isinstance(rec, (list, tuple)) and len(rec) > 0 else str(rec)
        s = str(txt).strip()
        if s and isinstance(poly, (list, tuple)) and len(poly) >= 4:
            spans.append({"text": s, "rect": normalize_poly(poly, width, height)})
    return spans


def cmd_paddleocr(args: argparse.Namespace) -> int:
    pages_dir = Path(args.pages_dir)
    out_dir = Path(args.out_dir)
    pages_out = out_dir / "pages"
    pages_out.mkdir(parents=True, exist_ok=True)

    png_files = sorted(pages_dir.glob("page_*.png"))
    total = len(png_files)
    if total == 0:
        emit({"type": "error", "message": "No rendered page PNGs found for PaddleOCR."})
        return 1

    emit({"type": "progress", "page": 0, "total": total, "message": "Loading PaddleOCR models..."})
    ocr = init_paddleocr(args.lang, args.gpu)

    md_sections: list[str] = []
    for idx, png_path in enumerate(png_files, start=1):
        m = re.search(r"page_(\d+)\.png$", png_path.name)
        page_num = int(m.group(1)) if m else idx
        span_file = pages_out / f"{page_num}.json"

        if span_file.exists() and not args.force:
            existing_spans = json.loads(span_file.read_text(encoding="utf-8"))
            page_text = "\n".join(s["text"] for s in existing_spans if s.get("text"))
            md_sections.append(f"## Page {page_num}\n\n{page_text}\n")
            emit({
                "type": "progress",
                "page": idx,
                "total": total,
                "message": f"PaddleOCR: cached page {page_num}/{total}",
            })
            continue

        w, h = read_png_size(png_path)
        if hasattr(ocr, "predict") and not hasattr(ocr, "ocr"):
            raw = ocr.predict(str(png_path))
        else:
            raw = ocr.ocr(str(png_path), cls=True) if "cls" in ocr.ocr.__code__.co_varnames else ocr.ocr(str(png_path))
        spans = extract_paddle_spans(raw, w, h)
        atomic_write_text(span_file, json.dumps(spans, ensure_ascii=False))

        page_text = "\n".join(s["text"] for s in spans)
        md_sections.append(f"## Page {page_num}\n\n{page_text}\n")
        emit({
            "type": "progress",
            "page": idx,
            "total": total,
            "message": f"PaddleOCR: page {page_num}/{total}",
        })

    md_path = out_dir / "ocr_output.md"
    atomic_write_text(md_path, "\n".join(md_sections).strip() + "\n")
    emit({"type": "done", "pages_completed": total, "markdown_path": str(md_path)})
    return 0


def html_to_plain_text(html: str) -> str:
    text = re.sub(r"<[^>]+>", " ", html or "")
    return re.sub(r"\s+", " ", text).strip()


def cmd_marker(args: argparse.Namespace) -> int:
    pdf_path = Path(args.pdf)
    out_dir = Path(args.out_dir)
    pages_out = out_dir / "pages"
    pages_out.mkdir(parents=True, exist_ok=True)
    md_path = out_dir / "ocr_output.md"

    emit({"type": "progress", "page": 0, "total": args.total_pages, "message": "Loading Marker models..."})

    try:
        from marker.converters.pdf import PdfConverter
        from marker.models import create_model_dict
        from marker.output import text_from_rendered

        artifact_dict = create_model_dict()
        converter = PdfConverter(artifact_dict=artifact_dict)
        emit({"type": "progress", "page": 0, "total": args.total_pages, "message": "Marker: converting PDF..."})
        rendered = converter(str(pdf_path))
        md_text, _, images = text_from_rendered(rendered)
        atomic_write_text(md_path, md_text)

        if images:
            img_dir = out_dir / "images"
            img_dir.mkdir(parents=True, exist_ok=True)
            for name, im in images.items():
                try:
                    im.save(img_dir / name)
                except Exception:
                    pass

        # Extract per-page text spans if Marker JSON / children blocks are present
        pages_written = 0
        try:
            from marker.config.parser import ConfigParser

            json_cfg = ConfigParser({"output_format": "json"}).generate_config_dict()
            json_conv = PdfConverter(artifact_dict=artifact_dict, config=json_cfg)
            json_rendered = json_conv(str(pdf_path))
            children = getattr(json_rendered, "children", None) or []
            for p_idx, page_node in enumerate(children, start=1):
                bbox = getattr(page_node, "bbox", None) or [0, 0, 1, 1]
                pw = max(1.0, float(bbox[2] - bbox[0]))
                ph = max(1.0, float(bbox[3] - bbox[1]))
                spans = []
                for blk in getattr(page_node, "children", None) or []:
                    b = getattr(blk, "bbox", None)
                    txt = html_to_plain_text(getattr(blk, "html", ""))
                    if b and txt:
                        spans.append({
                            "text": txt,
                            "rect": [
                                round(max(0.0, min(1.0, (float(b[0]) - bbox[0]) / pw)), 5),
                                round(max(0.0, min(1.0, (float(b[1]) - bbox[1]) / ph)), 5),
                                round(max(0.0, min(1.0, (float(b[2]) - bbox[0]) / pw)), 5),
                                round(max(0.0, min(1.0, (float(b[3]) - bbox[1]) / ph)), 5),
                            ],
                        })
                atomic_write_text(pages_out / f"{p_idx}.json", json.dumps(spans, ensure_ascii=False))
                pages_written += 1
        except Exception:
            pass

        emit({
            "type": "done",
            "pages_completed": pages_written or args.total_pages,
            "markdown_path": str(md_path),
        })
        return 0
    except ImportError:
        # Fallback to marker_single CLI if Python API differs
        marker_out = out_dir / "marker_raw"
        marker_out.mkdir(parents=True, exist_ok=True)
        cmd = ["marker_single", str(pdf_path), "--output_dir", str(marker_out), "--output_format", "markdown"]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            emit({"type": "error", "message": proc.stderr.strip() or "marker_single failed"})
            return proc.returncode
        md_candidates = list(marker_out.rglob("*.md"))
        if not md_candidates:
            emit({"type": "error", "message": "Marker finished but produced no Markdown file."})
            return 1
        atomic_write_text(md_path, md_candidates[0].read_text(encoding="utf-8"))
        emit({"type": "done", "pages_completed": args.total_pages, "markdown_path": str(md_path)})
        return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Atenas PDF OCR Worker")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("check")

    p_pad = sub.add_parser("paddleocr")
    p_pad.add_argument("--pages-dir", required=True)
    p_pad.add_argument("--out-dir", required=True)
    p_pad.add_argument("--lang", default="en")
    p_pad.add_argument("--gpu", action="store_true")
    p_pad.add_argument("--force", action="store_true")

    p_mar = sub.add_parser("marker")
    p_mar.add_argument("--pdf", required=True)
    p_mar.add_argument("--out-dir", required=True)
    p_mar.add_argument("--total-pages", type=int, default=1)
    p_mar.add_argument("--gpu", action="store_true")

    args = parser.parse_args()
    try:
        if args.command == "check":
            return cmd_check(args)
        if args.command == "paddleocr":
            return cmd_paddleocr(args)
        if args.command == "marker":
            return cmd_marker(args)
        return 1
    except Exception as exc:
        emit({"type": "error", "message": str(exc)})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
