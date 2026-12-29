"""Prüft das Lernen und seine Sperre ohne Internet: python -m unittest"""

import datetime as dt
import unittest

import numpy as np

import learn
from rainpack import MISSING, encode_rates

FIRST = dt.date(2026, 10, 1)


def code_of(rate):
    return int(encode_rates(np.array([rate]))[0])


def records(count, factor=1.0, better=0.1, wet=0.2, seed=1):
    """Tage, an denen das Modell `factor` mal so viel Regen zeigt wie gemessen und die Probe um `better` weniger Fehler hat."""
    random, days = np.random.default_rng(seed), []
    for number in range(count):
        rain = np.where(random.random(20000) < wet, random.gamma(0.8, 1.5, 20000), 0)
        error = random.uniform(0.05, 0.15, 3)
        days.append({"day": f"{FIRST + dt.timedelta(days=number)}", "forecast": learn.histogram(encode_rates(rain * factor)).tolist(),
                     "measured": learn.histogram(encode_rates(rain)).tolist(),
                     "trial": {"raw": error.tolist(), "corrected": (error * (1 - better + random.normal(0, 0.03))).tolist()}})
    return days


def after(days):
    return f"{FIRST + dt.timedelta(days=len(days))}"


class Table(unittest.TestCase):
    def test_a_perfect_model_stays_as_it_is(self):
        days = records(20)
        self.assertEqual(learn.learn_table(days, after(days)), list(range(learn.CODES)))

    def test_too_weak_rain_becomes_stronger_and_too_strong_rain_weaker(self):
        for factor, shift in ((0.6, 3), (1.7, -3)):
            days = records(20, factor)
            table = learn.learn_table(days, after(days))
            for rate in (0.5, 1, 3):
                self.assertAlmostEqual(table[code_of(rate)], code_of(rate) + shift, delta=1)

    def test_the_limits_hold_even_for_a_very_wrong_model(self):
        for factor in (0.05, 20):
            days = records(20, factor)
            table = np.array(learn.learn_table(days, after(days)))
            self.assertTrue(learn.is_table(table))
            self.assertTrue((np.diff(table) >= 0).all(), "stärker vorhergesagt bleibt stärker")
            self.assertEqual(table[0], 0, "Trockenes bleibt trocken")
            self.assertGreater(table[code_of(0.3)], 0, "nur Niesel bis 0,2 mm/h darf wegfallen")

    def test_dry_and_few_days_teach_nothing(self):
        days = records(learn.MIN_LEARN_DAYS - 1)
        self.assertIsNone(learn.learn_table(days, after(days)))
        dry = records(40, wet=0.01)
        self.assertIsNone(learn.learn_table(dry, after(dry)))

    def test_only_days_before_count_and_none_from_last_season(self):
        days = records(20)
        self.assertEqual(len(learn.recent(days, days[14]["day"])), 14)
        self.assertEqual(learn.recent(days, f"{FIRST + dt.timedelta(days=200)}"), [])

    def test_the_change_fades_out_and_missing_stays_missing(self):
        table = np.maximum(np.arange(learn.CODES) - 4, 0)
        codes = np.array([[0, 20, 20, 20, MISSING]], dtype=np.uint8)
        self.assertEqual(learn.correct(codes, table, np.array([[1, 1, 0.5, 0, 1]])).tolist(), [[0, 16, 18, 20, MISSING]])


class Judgement(unittest.TestCase):
    def judge(self, days, was_active=False):
        return learn.judge(days, after(days), was_active)

    def test_it_waits_for_enough_days_and_says_so(self):
        few = records(5)
        self.assertEqual(self.judge(few)["reason"], "sammelt: 5 von 12 Regentagen")
        days = records(20)
        for record in days[:12]:
            record["trial"] = None
        state = self.judge(days)
        self.assertEqual((state["active"], state["reason"]), (False, "Probe: 8 von 12 Regentagen"))

    def test_only_a_clear_advantage_switches_it_on(self):
        self.assertTrue(self.judge(records(30, better=0.1))["active"])
        for better in (0, 0.01, -0.1):
            self.assertFalse(self.judge(records(30, better=better))["active"], better)

    def test_a_few_lucky_days_are_not_enough(self):
        days = records(30, better=-0.01)
        for record in days[:4]:
            record["trial"]["corrected"] = [0, 0, 0]
        self.assertGreater(self.judge(days)["gain"], learn.MIN_GAIN)
        self.assertFalse(self.judge(days)["active"])

    def test_it_switches_off_when_the_last_days_got_worse(self):
        days = records(30, better=0.1)
        for record in days[-learn.RECENT_DAYS:]:
            record["trial"]["corrected"] = [value * 1.1 for value in record["trial"]["raw"]]
        self.assertGreater(self.judge(days)["gain"], 0)
        self.assertFalse(self.judge(days, was_active=True)["active"])

    def test_a_small_advantage_keeps_it_on_but_does_not_start_it(self):
        days = records(30, better=0.012)
        self.assertEqual([self.judge(days, active)["active"] for active in (False, True)], [False, True])


if __name__ == "__main__":
    unittest.main()
