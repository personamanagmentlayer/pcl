"""Continuous fuzzing of the remittance-advice parser.

Anything accepting a file format, a bank statement, a remittance advice or an external
webhook payload is a fuzzing target. A crash is a defect, not a finding.
Seed corpus in fuzz/corpus/, taken from real (anonymised) inputs.
"""
import sys

import atheris

with atheris.instrument_imports():
    from billing.remittance import parse_remittance


def one_input(data: bytes) -> None:
    try:
        parse_remittance(data)
    except ValueError:
        pass  # a rejection is correct behaviour; a crash is not


atheris.Setup(sys.argv, one_input)
atheris.Fuzz()
