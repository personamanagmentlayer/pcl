"""Deliberately incomplete test tree for the defective fixture.

Only FR-001 is named here. Every other requirement in the defective spec is therefore
referenced by no test, which is what makes TR005 fire when --tests points at this folder.
"""


def test_export_holds_only_period_invoices():
    """FR-001 — a period's export holds every invoice issued within that period."""
    assert True
