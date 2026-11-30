"""Time-constrained word voting and candidate-only reconciliation."""

from collections import Counter
from dataclasses import dataclass
import json
from statistics import median
import unicodedata


@dataclass(frozen=True)
class Word:
    text: str
    start: float
    end: float
    join_left: bool = False
    estimated: bool = False

    @property
    def midpoint(self) -> float:
        return (self.start + self.end) / 2


@dataclass
class Span:
    columns: list[dict[int, Word]]
    voted: tuple[Word | None, ...]
    alternatives: list[tuple[Word | None, ...]]
    agreed: bool
    request_id: int | None = None


def is_han(char: str) -> bool:
    return unicodedata.name(char, "").startswith(
        ("CJK UNIFIED IDEOGRAPH", "CJK COMPATIBILITY IDEOGRAPH")
    )


def word_key(text: str) -> str:
    return "".join(
        char
        for char in unicodedata.normalize("NFKC", text).casefold()
        if unicodedata.category(char)[0] in "LNM"
    )


def surfaces(text: str) -> list[tuple[str, bool]]:
    """Keep ASR spelling and punctuation while exposing individual Han characters."""
    words = []
    for block in text.split():
        parts = []
        buffer = ""
        for char in block:
            if is_han(char):
                if buffer:
                    if not word_key(buffer):
                        char = buffer + char
                    else:
                        parts.append(buffer)
                    buffer = ""
                parts.append(char)
            elif parts and not buffer and not word_key(char):
                parts[-1] += char
            else:
                buffer += char
        if buffer:
            parts.append(buffer)
        for index, part in enumerate(parts):
            if word_key(part):
                words.append((part, index > 0))
            elif words:
                previous, joined = words[-1]
                words[-1] = (previous + part, joined)
    return words


def render(words) -> str:
    result = []
    previous = None
    for word in words:
        if word is not None:
            separator = "" if previous is None or joins(previous, word) else " "
            result.append(separator + word.text)
            previous = word
    return "".join(result)


def joins(previous: Word, word: Word) -> bool:
    return word.join_left and any(is_han(char) for char in previous.text + word.text)


def _add_hypothesis(
    columns: list[dict[int, Word]], words: list[Word], model: int
) -> list[dict[int, Word]]:
    """Align a hypothesis to the existing profile with time-bounded substitutions."""
    if not columns:
        return [{model: word} for word in words]
    if not words:
        return columns

    gap_cost = 1.0
    rows = len(columns)
    width = len(words) + 1
    trace = [bytearray(width) for _ in range(rows + 1)]
    trace[0][1:] = bytes([3]) * len(words)
    previous = [index * gap_cost for index in range(width)]
    keys = [word_key(word.text) for word in words]
    for i, column in enumerate(columns, 1):
        timestamp = median(word.midpoint for word in column.values())
        column_keys = {word_key(word.text) for word in column.values()}
        current = [i * gap_cost]
        trace[i][0] = 2
        for j, word in enumerate(words, 1):
            distance = abs(word.midpoint - timestamp)
            match = keys[j - 1] in column_keys
            limit = 0.85 if match else 0.45
            substitution = (0.0 if match else 1.1) + distance
            diagonal = previous[j - 1] + substitution if distance <= limit else float("inf")
            deletion = previous[j] + gap_cost
            insertion = current[-1] + gap_cost
            score, operation = min((diagonal, 1), (deletion, 2), (insertion, 3))
            current.append(score)
            trace[i][j] = operation
        previous = current

    i, j = rows, len(words)
    aligned = []
    while i or j:
        operation = trace[i][j]
        if operation == 1:
            aligned.append({**columns[i - 1], model: words[j - 1]})
            i, j = i - 1, j - 1
        elif operation == 2:
            aligned.append(columns[i - 1])
            i -= 1
        else:
            aligned.append({model: words[j - 1]})
            j -= 1
    return aligned[::-1]


def _column_vote(column: dict[int, Word], model_count: int) -> Word | None:
    variants = [column.get(model) for model in range(model_count)]
    keys = [word_key(word.text) if word else None for word in variants]
    frequency = Counter(keys)
    winner = max(keys, key=frequency.__getitem__)
    return variants[keys.index(winner)]


def vote(hypotheses: list[list[Word]]) -> list[Span]:
    columns = []
    for model, hypothesis in enumerate(hypotheses):
        columns = _add_hypothesis(columns, hypothesis, model)

    result = []
    position = 0
    while position < len(columns):
        column = columns[position]
        agreed = len(column) == len(hypotheses) and len(
            {word_key(word.text) for word in column.values()}
        ) == 1
        group = [column]
        position += 1
        while not agreed and len(group) < 24 and position < len(columns):
            following = columns[position]
            if len(following) == len(hypotheses) and len(
                {word_key(word.text) for word in following.values()}
            ) == 1:
                break
            group.append(following)
            position += 1

        voted = tuple(_column_vote(item, len(hypotheses)) for item in group)
        alternatives = []
        seen = set()
        if not agreed:
            for model in range(len(hypotheses)):
                option = tuple(item.get(model) for item in group)
                text = render(option)
                if text not in seen:
                    alternatives.append(option)
                    seen.add(text)
        result.append(Span(group, voted, alternatives, agreed))
    return result


def parse_choice(reply: str, candidate_count: int) -> int | None:
    """Accept only the contract's exact object and an in-range integer."""
    try:
        fields = json.loads(reply, object_pairs_hook=tuple)
    except (TypeError, ValueError):
        return None
    if type(fields) is not tuple or len(fields) != 1 or fields[0][0] != "choice":
        return None
    choice = fields[0][1]
    return choice if type(choice) is int and 0 <= choice < candidate_count else None
