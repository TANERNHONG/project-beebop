from difflib import SequenceMatcher

from fastapi import HTTPException

from .consensus import surfaces
from .data import Edit, Segment, segment_json


def word_text(words):
    return "".join(("" if index == 0 or word.get("join_left") else " ") + word["text"]
                   for index, word in enumerate(words))


def timed_words(segment, text, start, end):
    previous = segment.words
    if text == segment.text:
        corrected = [(word["text"], word.get("join_left", False)) for word in previous]
    else:
        corrected = surfaces(text)
    edits = SequenceMatcher(a=[w["text"] for w in previous], b=[item[0] for item in corrected], autojunk=False)
    words = []
    for tag, left, right, begin, finish in edits.get_opcodes():
        if tag == "equal":
            words.extend({**w, "start": min(max(w["start"], start), end),
                          "end": min(max(w["end"], start), end), "join_left": join_left}
                         for w, (_, join_left) in zip(previous[left:right], corrected[begin:finish], strict=True))
        elif tag != "delete":
            lower = previous[left]["start"] if left < len(previous) else end
            upper = previous[right - 1]["end"] if right > left else lower
            if tag == "insert":
                lower = previous[left - 1]["end"] if left else start
            lower = min(max(lower, start), end)
            upper = min(max(upper, lower), end)
            width = (upper - lower) / (finish - begin)
            words.extend({"text": token, "start": lower + i * width, "end": lower + (i + 1) * width,
                          "agreement": None, "flagged": False, "overlap": False, "estimated": True,
                          "join_left": join_left}
                         for i, (token, join_left) in enumerate(corrected[begin:finish]))
    return words


def version(db, row, segment, actor, action, before):
    segment.version += 1
    db.add(Edit(recording_id=row.id, segment_id=segment.id, version=segment.version, action=action,
                editor=actor, before=before, after=segment_json(segment, row.speakers)))


def speaker_change(db, row, body, user):
    speakers = dict(row.speakers)
    if body.source not in speakers:
        raise HTTPException(404, "Speaker is no longer present")
    affected = [s for s in row.segments if s.speaker == body.source]
    before = {s.id: segment_json(s, speakers) for s in affected}
    if body.operation == "rename":
        if not body.name:
            raise HTTPException(422, "Enter a speaker name")
        speakers[body.source] = body.name
    elif body.operation == "merge":
        if body.target not in speakers or body.target == body.source:
            raise HTTPException(422, "Select another speaker to merge into")
        for item in affected:
            item.speaker = body.target
        del speakers[body.source]
    else:
        item = next((s for s in affected if s.id == body.segment_id), None)
        if item is None:
            raise HTTPException(422, "Select a segment from the source speaker")
        affected = [item]
        boundary = body.word_index
        if boundary is not None and not 0 < boundary < len(item.words):
            raise HTTPException(422, "Select a word inside the segment")
        if boundary is not None and not item.start < item.words[boundary]["start"] < item.end:
            raise HTTPException(422, "The selected word needs a distinct timestamp inside the segment")
        index = 1
        while f"reviewer-speaker-{index}" in speakers:
            index += 1
        label = f"reviewer-speaker-{index}"
        speakers[label] = body.name or f"Speaker {len(speakers) + 1}"
        if boundary is None:
            item.speaker = label
        else:
            right_words = [{**item.words[boundary], "join_left": False}, *item.words[boundary + 1:]]
            split_time = right_words[0]["start"]
            right = Segment(
                recording_id=row.id, start=split_time, end=item.end, speaker=label,
                text=word_text(right_words), initial_text=item.initial_text, words=right_words,
                flags=item.flags, candidates=item.candidates, resolved=item.resolved, version=0,
            )
            item.end = split_time
            item.words = [{**w, "end": min(w["end"], split_time)} for w in item.words[:boundary]]
            item.text = word_text(item.words)
            row.segments.append(right)
            db.flush()
            affected.append(right)
            before[right.id] = {}
        if not any(s.speaker == body.source for s in row.segments):
            del speakers[body.source]
    row.speakers = speakers
    for item in affected:
        version(db, row, item, user.name, body.operation, before[item.id])
