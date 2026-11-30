import io
import json
from urllib.parse import quote

from docx import Document
from fastapi import Response

from .data import recording_json


def timecode(seconds, srt=False):
    millis = round(seconds * 1000)
    minutes, second = divmod(millis // 1000, 60)
    hours, minute = divmod(minutes, 60)
    base = f"{hours:02}:{minute:02}:{second:02}"
    return f"{base},{millis % 1000:03}" if srt else base


def attachment(body, name, content_type):
    return Response(body, media_type=content_type, headers={
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name, safe='')}",
        "Cache-Control": "no-store",
    })


def transcript(row, format):
    name = f"{row.name}.{format}"
    segments = recording_json(row)["segments"]
    if format == "json":
        data = recording_json(row)
        data.update(asr_outputs=row.asr_outputs)
        return attachment(json.dumps(data, ensure_ascii=False, indent=2), name, "application/json")
    if format == "srt":
        blocks = [f"{index}\n{timecode(s['start'], True)} --> {timecode(s['end'], True)}\n"
                  f"{s['speaker_name']}: {s['text']}"
                  for index, s in enumerate((item for item in segments if item["text"]), 1)]
        return attachment("\n\n".join(blocks) + "\n", name, "application/x-subrip")
    lines = [f"[{timecode(s['start'])}] {s['speaker_name']}: {s['text']}" for s in segments if s["text"]]
    if format == "docx":
        document = Document()
        document.add_heading(row.name, 0)
        for line in lines:
            document.add_paragraph(line)
        buffer = io.BytesIO()
        document.save(buffer)
        return attachment(buffer.getvalue(), name, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    return attachment("\n".join(lines) + "\n", name, "text/plain")
