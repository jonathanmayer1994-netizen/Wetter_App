"""BEST WEATHER — lernt aus Regenmessern, wie stark das Modell den Regen im Mittel unter- oder überschätzt

Jeden Tag kommt je Modell ein Eintrag dazu: wie oft es welche Regenstärke vorhergesagt hat und wie oft die Stationen sie gemessen
haben (gauges.py). Aus den letzten Wochen entsteht eine Tabelle, die jede vorhergesagte Stärke durch die ebenso häufig gemessene ersetzt.

Die Tabelle gilt nicht einfach. Zuerst läuft sie zur Probe mit: Jeder Tag wird mit der Tabelle bewertet, die nur aus den Tagen davor
gelernt wurde. Auf die Karte kommt sie erst, wenn sie an genug Regentagen nachweislich näher an der Messung lag, und sie verschwindet
wieder, sobald das nicht mehr stimmt.

Grenzen: Trockenes bleibt trocken, keine Stärke ändert sich um mehr als das Doppelte, und nur Niesel bis 0,2 mm/h darf wegfallen.
"""

import datetime as dt

import numpy as np

from rainpack import MISSING, encode_rates

#: Alle Bytes, die bis zur größten Rate vorkommen
CODES = int(encode_rates(np.array([1000.0]))[0]) + 1
#: So weit zurück wird gelernt und geprüft; ein Tag zählt nach drei Wochen halb.
WINDOW_DAYS, HALF_LIFE_DAYS = 60, 21
#: Ein Tag sagt nur etwas aus, wenn an mindestens so vielen Messungen Regen fiel.
MIN_WET_SHARE = 0.02
MIN_LEARN_DAYS = 12
#: Seltenere Stärken übernehmen die Änderung der nächstschwächeren.
MIN_CASES = 300
#: Vier Stufen sind das Doppelte.
MAX_SHIFT = 4
LAST_DRIZZLE = int(encode_rates(np.array([0.2]))[0])

#: Schwellen in mm/h, an denen die Probe misst
RATES = (0.1, 0.3, 1.0)
MIN_TRIAL_DAYS = 12
#: Einschalten: im Mittel 2 % weniger Fehler, klar mehr als Zufall und an zwei von drei Regentagen besser
MIN_GAIN, MIN_CERTAINTY, MIN_GOOD_DAYS = 0.02, 2.0, 2 / 3
#: Ausschalten: Über so viele letzte Regentage war die Tabelle im Mittel nicht mehr besser.
RECENT_DAYS = 10


def histogram(codes):
    return np.bincount(np.minimum(np.asarray(codes).ravel(), CODES - 1), minlength=CODES)


def is_wet_day(record):
    measured = np.asarray(record["measured"])
    return measured[1:].sum() >= MIN_WET_SHARE * measured.sum()


def recent(records, day):
    """Regentage im Fenster vor `day`, der älteste zuerst."""
    first = f"{dt.date.fromisoformat(day) - dt.timedelta(days=WINDOW_DAYS):%Y-%m-%d}"
    return [record for record in sorted(records, key=lambda entry: entry["day"]) if first <= record["day"] < day and is_wet_day(record)]


def learn_table(records, day):
    """Tabelle Byte → Byte aus den Tagen vor `day` oder None, solange es zu wenige Regentage sind."""
    days = recent(records, day)
    if len(days) < MIN_LEARN_DAYS:
        return None
    ages = np.array([(dt.date.fromisoformat(day) - dt.date.fromisoformat(record["day"])).days for record in days])
    weights = 0.5 ** (ages / HALF_LIFE_DAYS)
    forecast, measured = ((weights[:, None] * np.array([record[key] for record in days])).sum(axis=0) for key in ("forecast", "measured"))
    # So oft wird eine Stärke erreicht oder übertroffen; die letzte Stelle ist null
    ours, theirs = (np.append(np.cumsum(counts[::-1])[::-1], 0) for counts in (forecast, measured))
    middle = (theirs[1:CODES] + theirs[2:]) / 2
    known = np.flatnonzero(middle >= MIN_CASES)
    table, shift = np.arange(CODES), 0
    if not len(known):
        return None
    for code in range(1, CODES):
        wanted = (ours[code] + ours[code + 1]) / 2
        if wanted >= MIN_CASES and wanted >= middle[known[-1]]:
            if wanted > theirs[1] and code <= LAST_DRIZZLE:
                table[code] = 0
                continue
            equal = np.interp(-np.log(wanted), -np.log(middle[known]), known + 1)
            shift = int(np.clip(np.rint(equal - code), -MAX_SHIFT, MAX_SHIFT))
        table[code] = min(max(code + shift, 1), CODES - 1)
    return [int(code) for code in np.maximum.accumulate(table)]


def is_table(table):
    """Passt eine gelesene Tabelle zum Format und zu den eigenen Grenzen?"""
    steps = np.asarray(table)
    kept = np.arange(CODES)
    return steps.shape == (CODES,) and steps[0] == 0 and bool(np.all((np.abs(steps - kept) <= MAX_SHIFT) | ((steps == 0) & (kept <= LAST_DRIZZLE))))


def correct(codes, table, share=1):
    """Wendet die Tabelle an. `share` von 0 bis 1 je Zelle lässt sie auslaufen; ohne Angabe bleibt ohne Angabe."""
    full = np.arange(256)
    full[:CODES] = table
    known = codes.astype(np.int16)
    changed = np.rint(known + share * (full[codes] - known)).astype(np.uint8)
    return np.where(codes == MISSING, codes, changed)


def gains(records, day):
    """Weniger Fehler je Regentag der Probe, als Anteil des mittleren Fehlers ohne Tabelle."""
    trials = [record["trial"] for record in recent(records, day) if record.get("trial")]
    if not trials:
        return np.array([])
    raw, corrected = (np.array([trial[key] for trial in trials], dtype=float) for key in ("raw", "corrected"))
    return ((raw - corrected) / np.maximum(raw.mean(axis=0), 1e-9)).mean(axis=1)


def ratios(records, day):
    """Wie oft das Modell eine Stärke zeigt, geteilt durch wie oft sie gemessen wurde; 1 wäre perfekt. Nur zum Nachlesen."""
    forecast, measured = (sum((np.asarray(record[key]) for record in recent(records, day)), np.zeros(CODES)) for key in ("forecast", "measured"))
    firsts = {rate: int(encode_rates(np.array([rate]))[0]) for rate in RATES}
    return {str(rate): round(float(forecast[first:].sum() / measured[first:].sum()), 2) for rate, first in firsts.items() if measured[first:].sum()}


def judge(records, day, was_active=False):
    """Darf die Tabelle auf die Karte? Zurück kommen Entscheidung, Zahlen und eine Begründung für Menschen."""
    learned, found = len(recent(records, day)), gains(records, day)
    state = {"active": False, "wetDays": learned, "trialDays": len(found), "gain": round(float(found.mean()), 4) if len(found) else None}
    if learned < MIN_LEARN_DAYS:
        return {**state, "reason": f"sammelt: {learned} von {MIN_LEARN_DAYS} Regentagen"}
    if len(found) < MIN_TRIAL_DAYS:
        return {**state, "reason": f"Probe: {len(found)} von {MIN_TRIAL_DAYS} Regentagen"}
    certainty = found.mean() / max(found.std(ddof=1) / np.sqrt(len(found)), 1e-9)
    is_proven = found.mean() >= MIN_GAIN and certainty >= MIN_CERTAINTY and (found > 0).mean() >= MIN_GOOD_DAYS
    still_helps = found.mean() > 0 and found[-RECENT_DAYS:].mean() > 0
    if (is_proven or was_active) and still_helps:
        return {**state, "active": True, "reason": f"gilt: {found.mean():.1%} weniger Fehler in der Probe"}
    return {**state, "reason": f"gilt nicht: Die Probe zeigt keinen sicheren Vorteil ({found.mean():+.1%})"}

